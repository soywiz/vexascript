package editor

func (w Workspace) recoverSourceForMemberAccessCompletion(d *Document, propertyStart, position, propertyEnd Position, prefix string) *Document {
	missingName := propertyStart == position && (d.Program == nil || d.Analysis == nil || propertyEnd == position)
	if missingName || (prefix == "#" && propertyEnd == position) {
		// A lone # is an incomplete private name. Replace it for parsing,
		// then filter the original candidates using the typed prefix.
		const placeholder = "__vexa_completion__"
		edited := Apply(d.Source, Edit{Range: Range{propertyStart, position}, NewText: placeholder})
		d = OpenWithImports(d.URI, edited, w.openProgram)
	}
	return d
}
