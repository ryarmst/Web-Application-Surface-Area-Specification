// CodeMirror 6 (plan D4), loaded only when a JSON editor opens.
import { json, jsonParseLinter } from "@codemirror/lang-json";
import { HighlightStyle, syntaxHighlighting, syntaxTree } from "@codemirror/language";
import { linter, lintGutter, type Diagnostic } from "@codemirror/lint";
import { EditorState, Prec, type Text } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { tags } from "@lezer/highlight";
import { basicSetup } from "codemirror";

export interface JsonEditorOptions {
  doc: string;
  onChange(text: string): void;
  /** Mod-Enter, or leaving the editor. */
  onCommit(): void;
  /** Schema problems for the current text, by JSON Pointer. */
  problems(text: string): Array<{ pointer: string; message: string }>;
}

const VALUE_NODES = new Set(["Object", "Array", "String", "Number", "True", "False", "Null"]);

/** The syntax node of the value at a JSON Pointer; the nearest existing ancestor when the pointer goes further. */
export function nodeAtPointer(state: EditorState, pointer: string): SyntaxNode | undefined {
  const top = syntaxTree(state).topNode;
  let node: SyntaxNode | null = top.firstChild;
  while (node && !VALUE_NODES.has(node.name)) node = node.nextSibling;
  if (!node) return undefined;
  const segments = pointer ? pointer.slice(1).split("/").map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~")) : [];
  const text = (n: SyntaxNode) => state.doc.sliceString(n.from, n.to);
  for (const segment of segments) {
    let next: SyntaxNode | undefined;
    if (node.name === "Object") {
      for (let p = node.firstChild; p; p = p.nextSibling) {
        if (p.name !== "Property") continue;
        const name = p.getChild("PropertyName");
        let key: string | undefined;
        try {
          key = name ? (JSON.parse(text(name)) as string) : undefined;
        } catch {
          key = undefined;
        }
        if (key === segment) {
          let v = p.lastChild;
          while (v && !VALUE_NODES.has(v.name)) v = v.prevSibling;
          next = v ?? name ?? p;
          break;
        }
      }
    } else if (node.name === "Array" && /^\d+$/.test(segment)) {
      let i = 0;
      for (let c = node.firstChild; c; c = c.nextSibling) {
        if (!VALUE_NODES.has(c.name)) continue;
        if (i++ === Number(segment)) {
          next = c;
          break;
        }
      }
    }
    if (!next) break;
    node = next;
  }
  return node;
}

/** For an Object or Array, only its first line, so a "required" error does not underline the whole object. */
function rangeOf(doc: Text, node: SyntaxNode): { from: number; to: number } {
  if (node.name !== "Object" && node.name !== "Array") return { from: node.from, to: node.to };
  return { from: node.from, to: Math.min(node.to, doc.lineAt(node.from).to) };
}

// DESIGN.md: colour carries meaning only, so JSON is told apart by shade and weight, which also works in both themes.
const jsonStyle = HighlightStyle.define([
  { tag: tags.propertyName, color: "var(--fg-1)", fontWeight: "600" },
  { tag: tags.string, color: "var(--fg-2)" },
  { tag: [tags.number, tags.bool, tags.null], color: "var(--fg-1)", fontStyle: "italic" },
  { tag: [tags.separator, tags.squareBracket, tags.brace], color: "var(--fg-3)" },
]);

export function createJsonEditor(parent: HTMLElement, options: JsonEditorOptions): { view: EditorView; setText(text: string): void } {
  const schemaLinter = linter(
    (view) => {
      const text = view.state.doc.toString();
      try {
        JSON.parse(text);
      } catch {
        return [];
      }
      return options.problems(text).map((p): Diagnostic => {
        const node = nodeAtPointer(view.state, p.pointer);
        const range = node ? rangeOf(view.state.doc, node) : { from: 0, to: 0 };
        return { ...range, severity: "error", message: p.pointer ? `${p.pointer}: ${p.message}` : p.message, source: "schema" };
      });
    },
    { delay: 150 },
  );
  const state = EditorState.create({
    doc: options.doc,
    extensions: [
      basicSetup,
      json(),
      syntaxHighlighting(jsonStyle),
      linter(jsonParseLinter()),
      schemaLinter,
      lintGutter(),
      // Wrap long ids and URLs so a narrow pane needs no sideways scrolling.
      EditorView.lineWrapping,
      // Highest precedence: the default keymap binds Mod-Enter to "insert blank line".
      Prec.highest(keymap.of([{ key: "Mod-Enter", run: () => (options.onCommit(), true) }])),
      EditorView.updateListener.of((u) => {
        if (u.docChanged) options.onChange(u.state.doc.toString());
        if (u.focusChanged && !u.view.hasFocus) options.onCommit();
      }),
      EditorView.theme({
        "&": { height: "100%", fontSize: "12px", backgroundColor: "var(--bg-1)", color: "var(--fg-1)" },
        ".cm-content": { fontFamily: "var(--font-mono)", caretColor: "var(--fg-1)" },
        ".cm-gutters": { backgroundColor: "var(--bg-1)", color: "var(--fg-3)", borderRight: "1px solid var(--line)" },
        ".cm-activeLine, .cm-activeLineGutter": { backgroundColor: "var(--bg-2)" },
        "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": { backgroundColor: "var(--accent-tint)" },
        ".cm-tooltip": { backgroundColor: "var(--bg-2)", border: "1px solid var(--line-strong)", color: "var(--fg-1)" },
        ".cm-cursor": { borderLeftColor: "var(--fg-1)" },
      }),
    ],
  });
  const view = new EditorView({ state, parent });
  return {
    view,
    setText(text) {
      if (view.state.doc.toString() === text) return;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
    },
  };
}
