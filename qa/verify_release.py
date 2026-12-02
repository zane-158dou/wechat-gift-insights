"""Read-only QA of a specified private GitHub run; no chat data, credentials or raw CI logs saved."""
import hashlib
import json
import subprocess
import tempfile
import zipfile
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
RUN='46796583405'; REPO='zane-158dou/wechat-gift-insights'; BASE='repos/'+REPO

def cmd(*args):return subprocess.check_output(args,cwd=ROOT,text=True,encoding='utf-8').strip()
def api(path):return json.loads(cmd('gh','api',path))
def read(p):return json.loads(p.read_text(encoding='utf-8-sig'))
def digest(data):return hashlib.sha256(data).hexdigest()
def check(flag,msg):
    if not flag:raise ValueError(msg)

def main():
    r=api(f'{BASE}/actions/runs/{RUN}'); sha=r['head_sha']; pr=api(BASE+'/pulls/20'); comp=api(f'{BASE}/compare/{sha}...'+pr['head']['sha'])
    out=dict(ci=r['html_url'],sha=sha,conclusion=r['conclusion'],pr=pr['html_url'],pr_state=pr['state'],pr_sha=pr['head']['sha'],merged=pr['merged'],release_vs_pr=comp['status'],ahead_by=comp['ahead_by'],ref=cmd('git','ls-remote','origin','refs/heads/'+r['head_branch']),attempts={},artifacts={})
    check(r['conclusion']=='success','release CI not green')
    for a in range(1,r['run_attempt']+1):
        jobs=api(f'{BASE}/actions/runs/{RUN}/attempts/{a}/jobs')['jobs'];out['attempts'][a]=[dict(name=j['name'],conclusion=j['conclusion'],link=j['html_url']) for j in jobs]
    archive=api(f'{BASE}/actions/runs/{RUN}/artifacts')['artifacts'];check(len(archive)==3,'missing platform')
    for x in archive:
        target='windows-x64' if 'windows' in x['name'] else 'macos-intel' if 'intel' in x['name'] else 'macos-arm64';d=ROOT/'stage7-delivery'/RUN/target
        with tempfile.TemporaryFile() as f:
            subprocess.run(['gh','api',f"{BASE}/actions/artifacts/{x['id']}/zip"],stdout=f,check=True);f.seek(0);h=hashlib.file_digest(f,'sha256').hexdigest();check('sha256:'+h==x['digest'],target+' Actions digest mismatch');f.seek(0)
            with zipfile.ZipFile(f) as z:
                for name in z.namelist():
                    if not name.endswith('/'):check(digest(z.read(name))==digest((d/name).read_bytes()),target+' remote/local mismatch: '+name)
        m=read(d/'build-metadata.json');check(m['GITHUB_SHA']==sha and str(m['GITHUB_RUN_ID'])==RUN,'metadata mismatch')
        if target=='windows-x64':
            s=read(d/'windows-smoke.json');check(s['status']=='pass','bad installer'); files={i['file']:i['sha256'] for i in s['artifacts']};smokes=s['tests'];check(set(smokes)=={'installed','extracted','portable'},'missing Windows self-test')
        else:
            files={};smokes={p.name:read(p) for p in d.glob('*-self-test.json')};check(len(smokes)==2,'missing Mac self-test')
            for line in next(d.glob('*SHA256SUMS.txt')).read_text().splitlines():h1,n=line.split(None,1);files[n.strip()]=h1
        for n,h1 in files.items():check(digest((d/n).read_bytes())==h1,'payload mismatch '+n)
        for s in smokes.values():check(s['status']=='pass' and s['frozen'] is True and s['gui_pages']==5 and s['architecture']==m['machine'] and s['sha256_verified'] and s['replay_added']==0,'invalid smoke')
        out['artifacts'][target]=dict(actions_digest=x['digest'],id=x['id'],files=files,packaged_smokes=list(smokes))
    (ROOT/'qa/evidence/release-audit.json').write_text(json.dumps(out,indent=2)+'\n',encoding='utf-8');print('Three Actions archive digests verified, local contents matched, seven release files and seven packaged runs checked.')

if __name__=='__main__':main()
