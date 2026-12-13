package syntax

type ReceiverLabel struct {
	Base
	Name  string `json:"name"`
	Label string `json:"receiverLabel"`
}
