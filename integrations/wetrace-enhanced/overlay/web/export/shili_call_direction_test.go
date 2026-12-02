package export

import (
	"encoding/json"
	"errors"
	"github.com/afumu/wetrace/internal/model"
	"testing"
)

func TestAmbiguousV4CallOptIn(t *testing.T) {
	peer := "peer_wxid"
	call := shiliText(2, true, peer, "Peer", "call marker")
	call.Version = model.WeChatV4
	call.Type = model.MessageTypeVOIP
	rows := []*model.Message{call, shiliText(1, true, "owner", "Owner", "owner evidence"), shiliText(3, false, peer, "Peer", "peer evidence")}
	if _, _, err := BuildShiliChat(peer, "Peer", rows, shiliLoc); !errors.Is(err, ErrShiliCallDirection) {
		t.Fatal(err)
	}
	raw, sum, err := buildShiliChat(peer, "Peer", rows, shiliLoc, true)
	var doc shiliEnvelope
	if err != nil || json.Unmarshal(raw, &doc) != nil || doc.ExcludedCalls != 1 || len(doc.BlobData.Messages) != 2 || sum.Total != 3 || sum.Omitted["call_direction"] != 1 {
		t.Fatal(err, sum)
	}
	for _, other := range []*model.Message{shiliText(4, false, "third", "third", "third text"), shiliText(5, true, peer, "peer", "contradictory text")} {
		if _, _, err := buildShiliChat(peer, "Peer", append(rows, other), shiliLoc, true); err == nil {
			t.Fatal("accepted identity conflict")
		}
	}
	if _, _, err := buildShiliChat(peer, "Peer", rows[:2], shiliLoc, true); err == nil {
		t.Fatal("missing peer witness")
	}
}
