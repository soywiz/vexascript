package lsp

import (
	"encoding/json"
)

func (s *server) sendClientRequest(method string, params any) error {
	s.nextRequest++
	message := map[string]any{"jsonrpc": "2.0", "id": s.nextRequest, "method": method}
	if params != nil {
		message["params"] = params
	}
	return writeMessage(s.out, message)
}

func (s *server) requestConfiguration() error {
	if err := s.sendClientRequest("workspace/configuration", map[string]any{
		"items": []map[string]string{{"section": "vexa"}},
	}); err != nil {
		return err
	}
	s.configurationID = s.nextRequest
	return nil
}

func (s *server) handleClientResponse(message []byte) error {
	if s.configurationID == 0 || s.shutdown {
		return nil
	}
	var response struct {
		ID     uint64
		Result []struct {
			InlayHints struct {
				Parameters *bool
				Types      *bool
			}
			Lsp struct {
				Timings struct {
					Enabled     bool
					CacheEvents struct{ Enabled bool }
				}
			}
			ReferenceCodeLens struct {
				Enabled bool
			}
		}
	}
	if err := json.Unmarshal(message, &response); err != nil || response.ID != s.configurationID {
		return nil
	}
	s.configurationID = 0
	if len(response.Result) == 0 {
		return nil
	}
	config := response.Result[0]
	s.timings = config.Lsp.Timings.Enabled
	s.timingCacheEvents = s.timings && config.Lsp.Timings.CacheEvents.Enabled
	parameters := config.InlayHints.Parameters == nil || *config.InlayHints.Parameters
	types := config.InlayHints.Types == nil || *config.InlayHints.Types
	if parameters != s.inlayParameters || types != s.inlayTypes {
		s.inlayParameters, s.inlayTypes = parameters, types
		if err := s.sendClientRequest("workspace/inlayHint/refresh", nil); err != nil {
			return err
		}
	}
	if config.ReferenceCodeLens.Enabled != s.referenceCodeLens {
		s.referenceCodeLens = config.ReferenceCodeLens.Enabled
		return s.sendClientRequest("workspace/codeLens/refresh", nil)
	}
	return nil
}

func (s *server) refreshDocuments() error {
	s.imports.Clear()
	return s.reanalyzeDocuments()
}

func (s *server) reanalyzeDocuments() error {
	s.memberSession.Clear()
	clear(s.artifacts)
	for _, uri := range s.documentURIs {
		doc := s.docs[uri]
		doc.declarations = nil
		s.docs[uri] = doc
		s.docs[uri] = s.analyzeDocument(uri, doc.Source, doc.version)
	}
	return s.sendClientRequest("workspace/diagnostic/refresh", nil)
}

func resolveCodeAction(params json.RawMessage) json.RawMessage {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(params, &fields); err != nil {
		return params
	}
	var edit struct {
		Changes         map[string]json.RawMessage
		DocumentChanges []json.RawMessage
	}
	if err := json.Unmarshal(fields["edit"], &edit); err == nil && (len(edit.Changes) > 0 || len(edit.DocumentChanges) > 0) {
		return params
	}
	var data struct {
		Kind      string
		Edit      json.RawMessage
		PriorData json.RawMessage
	}
	if err := json.Unmarshal(fields["data"], &data); err != nil || data.Kind != "vexa.deferredEdit" || len(data.Edit) == 0 || string(data.Edit) == "null" {
		return params
	}
	fields["edit"] = data.Edit
	if data.PriorData == nil {
		delete(fields, "data")
	} else {
		fields["data"] = data.PriorData
	}
	resolved, _ := json.Marshal(fields)
	return resolved
}
