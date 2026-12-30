// The order of a JSON document's keys, which a map loses. The page lists some of what it saves in the order it is
// saved in (canvases, archived sessions), so a workspace that Still writes back itself (nowindow.go) keeps it.
package main

import (
	"bytes"
	"encoding/json"
	"sort"
)

// order is where a document's keys stood: an object's, and the same for what each of them, or of a list's items, holds.
type order struct {
	keys  []string
	kids  map[string]*order
	items []*order
}

// orderOf reads it off a document as it was written.
func orderOf(raw []byte) (*order, error) {
	return readOrder(json.NewDecoder(bytes.NewReader(raw)))
}

func readOrder(dec *json.Decoder) (*order, error) {
	tok, err := dec.Token()
	if err != nil {
		return nil, err
	}
	o := &order{}
	switch tok {
	case json.Delim('{'):
		o.kids = map[string]*order{}
		for dec.More() {
			k, err := dec.Token()
			if err != nil {
				return nil, err
			}
			key, _ := k.(string)
			kid, err := readOrder(dec)
			if err != nil {
				return nil, err
			}
			if _, twice := o.kids[key]; !twice {
				o.keys = append(o.keys, key)
			}
			o.kids[key] = kid
		}
	case json.Delim('['):
		for dec.More() {
			kid, err := readOrder(dec)
			if err != nil {
				return nil, err
			}
			o.items = append(o.items, kid)
		}
	default:
		return nil, nil
	}
	_, err = dec.Token() // what closes it
	return o, err
}

// write is v as JSON, its keys where they stood: new ones come after, by name. With no order, all are new.
func (was *order) write(out *bytes.Buffer, v any) error {
	switch x := v.(type) {
	case map[string]any:
		keys, seen := make([]string, 0, len(x)), make(map[string]bool, len(x))
		if was != nil {
			for _, k := range was.keys {
				if _, ok := x[k]; ok {
					keys, seen[k] = append(keys, k), true
				}
			}
		}
		had := len(keys)
		for k := range x {
			if !seen[k] {
				keys = append(keys, k)
			}
		}
		sort.Strings(keys[had:])
		out.WriteByte('{')
		for i, k := range keys {
			if i > 0 {
				out.WriteByte(',')
			}
			if err := was.write(out, k); err != nil {
				return err
			}
			out.WriteByte(':')
			var kid *order
			if was != nil {
				kid = was.kids[k]
			}
			if err := kid.write(out, x[k]); err != nil {
				return err
			}
		}
		out.WriteByte('}')
	case []any:
		out.WriteByte('[')
		for i, item := range x {
			if i > 0 {
				out.WriteByte(',')
			}
			var kid *order
			if was != nil && i < len(was.items) {
				kid = was.items[i]
			}
			if err := kid.write(out, item); err != nil {
				return err
			}
		}
		out.WriteByte(']')
	default: // a string, a number as it was written, true, false or null
		var one bytes.Buffer
		enc := json.NewEncoder(&one)
		enc.SetEscapeHTML(false) // as the page writes them
		if err := enc.Encode(x); err != nil {
			return err
		}
		out.Write(bytes.TrimSuffix(one.Bytes(), []byte("\n")))
	}
	return nil
}
