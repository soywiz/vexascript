package lsp

import "encoding/json"

type initializationOptions struct {
	WorkspaceFileWatcher       bool
	EnableLspTimings           bool
	EnableLspTimingCacheEvents bool
	EnableReferenceCodeLens    bool
	EnableInlayHintsParameters *bool
	EnableInlayHintsTypes      *bool
}

type clientSettings struct {
	referenceCodeLens bool
	inlayParameters   bool
	inlayTypes        bool
	timings           bool
	timingCacheEvents bool
}

func (s *clientSettings) apply(options initializationOptions) {
	s.referenceCodeLens = options.EnableReferenceCodeLens
	s.inlayParameters = options.EnableInlayHintsParameters == nil || *options.EnableInlayHintsParameters
	s.inlayTypes = options.EnableInlayHintsTypes == nil || *options.EnableInlayHintsTypes
	s.timings = options.EnableLspTimings
	s.timingCacheEvents = s.timings && options.EnableLspTimingCacheEvents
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
	previous := s.clientSettings
	s.clientSettings.apply(initializationOptions{
		EnableInlayHintsParameters: config.InlayHints.Parameters,
		EnableInlayHintsTypes:      config.InlayHints.Types,
		EnableReferenceCodeLens:    config.ReferenceCodeLens.Enabled,
		EnableLspTimings:           config.Lsp.Timings.Enabled,
		EnableLspTimingCacheEvents: config.Lsp.Timings.CacheEvents.Enabled,
	})
	if s.inlayParameters != previous.inlayParameters || s.inlayTypes != previous.inlayTypes {
		if err := s.sendClientRequest("workspace/inlayHint/refresh", nil); err != nil {
			return err
		}
	}
	if s.referenceCodeLens != previous.referenceCodeLens {
		return s.sendClientRequest("workspace/codeLens/refresh", nil)
	}
	return nil
}
