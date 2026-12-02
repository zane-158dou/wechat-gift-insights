"""Integrity tests through detection, canonical outputs, manifest and profile writer."""
import json
import tempfile
import unittest
from pathlib import Path
from exporter import convert, ExportError

BIG = 987654321012345678901


def fixture(source):
    rows = []
    for i, (sid, own, typ, body, epoch) in enumerate([
        ('peer', False, 'reply', 'answer', 30), ('system', None, 'system', 'notice', 20),
        ('self', True, 'text', 'question', 10), ('self', True, 'voice', '[voice]', 30)]):
        name = 'changed' if i == 3 else 'same'
        code = {'text':1,'system':10000,'reply':244813135921 if source != 'moect' else 11001,'voice':34}[typ]
        if source == 'generic':
            row = dict(sender_id=sid,sender=name,is_self=own,conversation_id='peer',is_group=False,type=typ,
                       timestamp=epoch,content=body,id=BIG+i)
            if i == 0: row.update(quoted_content='reference',reply_to_message_id=BIG+2)
            if i == 3: row['voice_transcript']='spoken'
        elif source == 'wetrace':
            row = dict(senderWxid=sid,senderName=name,isSelf=own,talker='peer',isChatRoom=False,type=code,
                       createTime=epoch,content=body,serverId=BIG+i)
            if i == 0: row.update(extra=dict(replyText=body,quotedContent='reference',quotedServerId=BIG+2))
            if i == 3: row.update(contents=dict(voiceText='spoken'))
        elif source == 'wda':
            row = dict(senderUsername=sid,senderDisplayName=name,isSent=own,type=code,createTime=epoch,content=body,serverId=BIG+i)
            if i == 0: row.update(quoteContent='reference',quoteServerId=BIG+2)
            if i == 3: row.update(voiceTranscript='spoken',voiceTranscriptStatus='success')
        else:
            row = dict(sender_wxid=sid,sender=name,is_sender=own,session='peer',type=code,create_time=epoch,text=body,server_id=BIG+i)
            if i == 0: row.update(quote=dict(text='reference',server_id=BIG+2))
        rows.append(row)
    if source == 'wda': return dict(schemaVersion=1,account='self',exportedAt='now',filters={},conversation=dict(username='peer',displayName='same',isGroup=False),messages=rows)
    if source == 'moect': return dict(metadata=dict(application='Moect',version='1',exported_at='now',name='same',session='peer'),count=4,messages=rows)
    if source == 'wetrace': return dict(success=True,total=4,data=rows)
    return dict(messageCount=4,messages=rows)


class Stage3(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(); self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)

    def run_doc(self, doc, options=None):
        path = self.root/'input.json'
        path.write_text(json.dumps(doc),encoding='utf-8')
        return convert([path],self.root/'out',options=options)

    def test_four_adapters(self):
        for source in ('generic','wda','moect','wetrace'):
            with self.subTest(source=source):
                dest, m = self.run_doc(fixture(source))
                self.assertEqual(m['sources'][0]['source'],source)
                entry, = m['shili_private_chat_files']
                self.assertEqual({p['sender_id'] for p in m['summary']['participants']},{'self','peer'})
                self.assertEqual((entry['counts'],entry['source_rows'],entry['omitted_system_or_empty'],entry['eligibleCount']),([2,1],4,1,2 if source=='moect' else 3))
                rows=json.loads((dest/entry['file']).read_text(encoding='utf-8'))['blob_data']['messages']
                self.assertEqual([r['origin_row'] for r in rows],[3,1,4])
                self.assertEqual([r['sender_id'] for r in rows],['self','peer','self'])
                self.assertEqual([r['alias'] for r in rows],['same','same','changed'])
                self.assertEqual((rows[1]['content'],rows[1]['quotedContent'],rows[1]['replyToServerId']),('answer','reference',str(BIG+2)))
                self.assertEqual(rows[1]['origin_sha256'],m['sources'][0]['sha256'])
                self.assertEqual(rows[1]['origin_file'],'input.json')
                if source!='moect': self.assertIs(rows[2]['voice_transcript'],True)
                else: self.assertEqual(rows[2]['type'],'non_text')

    def test_no_fallback_on_count_mismatch(self):
        for source in ('generic','wda','moect','wetrace'):
            with self.subTest(source=source):
                doc=fixture(source); doc['total']=5
                with self.assertRaises(ExportError): self.run_doc(doc)
                self.assertEqual(list((self.root/'out').iterdir()),[])

    def test_conflicts_even_if_excluded(self):
        for extra in (dict(sender_id='third'),dict(sender_id='peer'),dict(sender_id=None,sender='same'),dict(isSelf=False)):
            doc=fixture('generic'); rows=doc['messages']; rows.append(dict(rows[2],id=9,type='image',**extra)); doc['messageCount']=5
            dest,m=self.run_doc(doc,dict(include_non_text=False))
            self.assertEqual(m['shili_private_chat_files'][0]['status'],'skipped')
            self.assertFalse(list(dest.glob('shili-private-chats/*.json')))

    def test_collision_before_options(self):
        doc=fixture('generic'); doc['messages'].append(dict(doc['messages'][0],quoted_content='different')); doc['messageCount']=5
        with self.assertRaises(ExportError): self.run_doc(doc,dict(include_quotes=False))
        self.assertEqual(list((self.root/'out').iterdir()),[])

    def test_group_limit_and_unknown_time(self):
        for patch, reason in [(dict(is_group=True),'group_chat'),(dict(quoted_content='🙂'*301),'quote_over_shili_limit'),
                              (dict(content='x'*256001),'message_over_shili_limit')]:
            doc=fixture('generic');doc['messages'][0].update(patch)
            dest,m=self.run_doc(doc);self.assertEqual(m['shili_private_chat_files'][0]['reason'],reason)
            self.assertFalse(list(dest.glob('shili-private-chats/*.json')))
        doc=fixture('generic');doc['messages'][0]['timestamp']='2025-01-01'
        dest,m=self.run_doc(doc); entry=m['shili_private_chat_files'][0]
        self.assertEqual(entry['order'],'source_order'); rows=json.loads((dest/entry['file']).read_text())['blob_data']['messages']
        self.assertEqual([r['origin_row'] for r in rows],[1,3,4]); self.assertNotIn('created_at',rows[0])

    def test_vendor_source_locators_and_archive_counts(self):
        import zipfile
        for source, member, offset in [('wda','conversations/peer/messages.json',0),('wetrace','data.js',0),('moect','input.jsonl',1)]:
            doc=fixture(source); path=self.root/('input.jsonl' if source=='moect' else 'input.zip')
            if source=='moect':
                path.write_text('\n'.join(map(json.dumps,[{'metadata':doc['metadata']},*doc['messages']])),encoding='utf-8')
            else:
                with zipfile.ZipFile(path,'w') as z:
                    if source=='wetrace': z.writestr(member,'window.CHAT_DATA = '+json.dumps(doc['data'])+';')
                    else:
                        stats=dict(messages=4,conversations=1)
                        manifest=dict(account='self',schemaVersion=1,format='json',exportId='id',stats=stats)
                        z.writestr('manifest.json',json.dumps(manifest)); z.writestr(member,json.dumps(doc))
            dest,m=convert([path],self.root/'out');entry,=m['shili_private_chat_files']
            rows=json.loads((dest/entry['file']).read_text(encoding='utf-8'))['blob_data']['messages']
            self.assertEqual([(r['origin_file'],r['origin_row']) for r in rows],[(member,i+offset) for i in (3,1,4)])
            if source=='wda':
                stats['messages']=5
                with zipfile.ZipFile(path,'w') as z:
                    z.writestr('manifest.json',json.dumps(manifest)); z.writestr(member,json.dumps(doc))
                with self.assertRaises(ExportError): convert([path],self.root/'incomplete')
                self.assertEqual(list((self.root/'incomplete').iterdir()),[])

    def test_one_sided_or_placeholder_only_peer_not_ready(self):
        for delta,reason in [(dict(content='【图片 1】'),'both_parties_need_evidence'),(dict(content=''),'both_parties_required')]:
            doc=fixture('generic');doc['messages'][0].update(delta)
            dest,m=self.run_doc(doc);self.assertEqual(m['shili_private_chat_files'][0]['reason'],reason)
            self.assertFalse(list(dest.glob('shili-private-chats/*.json')))
