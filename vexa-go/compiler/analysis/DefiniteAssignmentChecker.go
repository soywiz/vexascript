package analysis

import (
	"fmt"
	"maps"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type definiteAssignmentDiagnostic struct {
	VariableName             string `json:"variableName"`
	DeclarationKeywordOffset int    `json:"declarationKeywordOffset"`
	DeclarationNameOffset    int    `json:"declarationNameOffset"`
}

type assignmentState map[*Binding]bool

type definiteAssignments struct {
	result       *Result
	declarations map[*Binding]definiteAssignmentDiagnostic
	reported     map[*syntax.Identifier]bool
}

func (r *Result) checkDefiniteAssignments() {
	checker := definiteAssignments{result: r, declarations: make(map[*Binding]definiteAssignmentDiagnostic), reported: make(map[*syntax.Identifier]bool)}
	checker.statements(r.program.Body, make(assignmentState))
}

func (c *definiteAssignments) statements(nodes []syntax.Node, assigned assignmentState) {
	for _, node := range nodes {
		c.visit(node, assigned)
	}
}

func (c *definiteAssignments) visit(node syntax.Node, assigned assignmentState) {
	switch node := node.(type) {
	case nil:
		return
	case *syntax.Identifier:
		c.read(node, assigned)
	case *syntax.Variable:
		for _, declarator := range node.Declarators() {
			c.variable(node, declarator, assigned)
		}
	case *syntax.Binary:
		if node.Kind == syntax.AssignmentExpression {
			c.assignmentTarget(node.Left, assigned, node.Operator != "=")
			c.visit(node.Right, assigned)
			c.mark(node.Left, assigned)
		} else {
			c.visit(node.Left, assigned)
			c.visit(node.Right, assigned)
		}
	case *syntax.Update:
		c.visit(node.Argument, assigned)
		c.mark(node.Argument, assigned)
	case *syntax.Member:
		c.assignmentTarget(node, assigned, true)
	case *syntax.If:
		c.visit(node.Condition, assigned)
		thenState, elseState := maps.Clone(assigned), maps.Clone(assigned)
		c.visit(node.ThenBranch, thenState)
		c.visit(node.ElseBranch, elseState)
		mergeAssignmentBranches(assigned, thenState, elseState)
	case *syntax.While:
		c.visit(node.Condition, assigned)
		c.visit(node.Body, maps.Clone(assigned))
	case *syntax.DoWhile:
		c.visit(node.Body, assigned)
		c.visit(node.Condition, assigned)
	case *syntax.ForLoop:
		c.visit(node.Initializer, assigned)
		c.visit(node.Condition, assigned)
		body := maps.Clone(assigned)
		c.visit(node.Body, body)
		c.visit(node.Update, body)
	case *syntax.ForEach:
		c.visit(node.Iterator, assigned)
		c.visit(node.Iterable, assigned)
		c.visit(node.Body, maps.Clone(assigned))
	case *syntax.Switch:
		c.visit(node.Discriminant, assigned)
		var branches []assignmentState
		hasDefault := false
		for _, entry := range node.Cases {
			branch := maps.Clone(assigned)
			c.visit(entry.Test, branch)
			c.statements(entry.Consequent, branch)
			branches = append(branches, branch)
			hasDefault = hasDefault || entry.Test == nil
		}
		if !hasDefault {
			branches = append(branches, maps.Clone(assigned))
		}
		mergeAssignmentBranches(assigned, branches...)
	case *syntax.Try:
		body := maps.Clone(assigned)
		c.visit(node.TryBlock, body)
		if node.CatchClause != nil {
			caught := maps.Clone(assigned)
			c.visit(node.CatchClause.Body, caught)
			mergeAssignmentBranches(assigned, body, caught)
		} else {
			mergeAssignmentBranches(assigned, body)
		}
		if node.FinallyBlock != nil {
			c.visit(node.FinallyBlock, assigned)
		}
	case *syntax.Function:
		c.visit(node.Body, maps.Clone(assigned))
	case *syntax.Arrow:
		c.visit(node.Body, maps.Clone(assigned))
	case *syntax.Class:
		c.class(node, maps.Clone(assigned))
	case *syntax.Namespace:
		c.visit(node.Body, maps.Clone(assigned))
	case *syntax.With:
		c.visit(node.Object, assigned)
		c.visit(node.Body, assigned)
	case *syntax.Block:
		if node != nil {
			c.statements(node.Body, assigned)
		}
	default:
		if node != nil {
			first := true
			syntax.WalkNodes(node, func(child syntax.Node) bool {
				if first {
					first = false
					return true
				}
				c.visit(child, assigned)
				return false
			}, nil)
		}
	}
}

func mergeAssignmentBranches(target assignmentState, branches ...assignmentState) {
	clear(target)
	if len(branches) == 0 {
		return
	}
	for binding := range branches[0] {
		assigned := true
		for _, branch := range branches[1:] {
			assigned = assigned && branch[binding]
		}
		if assigned {
			target[binding] = true
		}
	}
}

func (c *definiteAssignments) variable(declaration, node *syntax.Variable, assigned assignmentState) {
	if node.ReceiverType != nil {
		return
	}
	identifiers := syntax.BindingIdentifiers(node.Name)
	if node.DeclarationKind == "var" && !node.Declared && !node.Unchecked {
		for _, identifier := range identifiers {
			c.register(identifier, declaration, assigned)
		}
	}
	c.visit(node.Delegate, assigned)
	c.visit(node.Initializer, assigned)
	if node.Delegate != nil || node.Initializer != nil {
		for _, identifier := range identifiers {
			c.mark(identifier, assigned)
		}
	}
}

func (c *definiteAssignments) class(class *syntax.Class, assigned assignmentState) {
	var fields []*syntax.Field
	var constructor *syntax.Method
	for _, node := range class.Members {
		switch member := node.(type) {
		case *syntax.Field:
			if member.DeclarationKind == "var" && !member.Declared && !member.Abstract && !member.Optional && !member.DefiniteAssignment && !member.Unchecked {
				c.register(member.Name, member, assigned)
				fields = append(fields, member)
			}
		case *syntax.Method:
			if member.Name.Name == "constructor" && constructor == nil {
				constructor = member
			}
		}
	}
	for _, node := range class.Members {
		if field, ok := node.(*syntax.Field); ok && field.Initializer != nil {
			c.visit(field.Initializer, assigned)
			c.mark(field.Name, assigned)
		}
	}
	for _, init := range class.InitBlocks {
		c.visit(init.Body, assigned)
	}
	if constructor != nil {
		c.visit(constructor.Body, assigned)
	}
	for _, field := range fields {
		binding := c.result.Bindings[field.Name]
		if binding == nil {
			binding = c.result.classes[class.Name.Name].Members[field.Name.Name]
		}
		if declaration, registered := c.declarations[binding]; registered && !assigned[binding] {
			c.result.Issues = append(c.result.Issues, Issue{Code: CodeClassFieldNotInitialized, Range: field.Name.Range, Data: declaration,
				Message: fmt.Sprintf("Class field '%s' is not initialized", field.Name.Name)})
		}
	}
	for _, member := range class.Members {
		if method, ok := member.(*syntax.Method); ok && method != constructor {
			c.visit(method.Body, maps.Clone(assigned))
		}
	}
}

func (c *definiteAssignments) register(name *syntax.Identifier, declaration syntax.Node, assigned assignmentState) {
	if binding := c.result.Bindings[name]; binding != nil {
		c.declarations[binding] = definiteAssignmentDiagnostic{name.Name, declaration.Location().Start.Offset, name.Range.Start.Offset}
		delete(assigned, binding)
	}
}

func (c *definiteAssignments) assignmentTarget(target syntax.Node, assigned assignmentState, read bool) {
	if member, ok := target.(*syntax.Member); ok {
		c.visit(member.Object, assigned)
		if member.Computed {
			c.visit(member.Property, assigned)
		} else if read {
			c.read(assignmentName(target), assigned)
		}
	} else if name, ok := target.(*syntax.Identifier); ok {
		if read {
			c.read(name, assigned)
		}
	} else {
		c.visit(target, assigned)
	}
}

func assignmentName(target syntax.Node) *syntax.Identifier {
	switch target := target.(type) {
	case *syntax.Identifier:
		return target
	case *syntax.Member:
		if receiver, ok := target.Object.(*syntax.Identifier); ok && receiver.Name == "this" && !target.Computed {
			identifier, _ := target.Property.(*syntax.Identifier)
			return identifier
		}
	}
	return nil
}

func (c *definiteAssignments) mark(target syntax.Node, assigned assignmentState) {
	binding := c.result.Bindings[assignmentName(target)]
	if _, checked := c.declarations[binding]; checked {
		assigned[binding] = true
	}
}

func (c *definiteAssignments) read(name *syntax.Identifier, assigned assignmentState) {
	binding := c.result.Bindings[name]
	if declaration, checked := c.declarations[binding]; checked && !assigned[binding] && !c.reported[name] {
		c.reported[name] = true
		c.result.Issues = append(c.result.Issues, Issue{Code: CodeVariableUsedBeforeInitialization, Range: name.Range, Data: declaration,
			Message: fmt.Sprintf("Variable '%s' is used before being initialized", name.Name)})
	}
}
