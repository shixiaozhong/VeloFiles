import { Editor, type EditorRef } from "nsh/base";
import { previewCodeWrap } from "../../store";
import { previewPosition, rememberScroll } from "./previewPosition";

export function CodePreviewBody(props: { revision: string; content: string; language: string }) {
  let editor: EditorRef;
  const onScroll = rememberScroll(previewPosition(props.revision), (offset) => editor.setScrollOffset(offset));
  return (
    <Editor
      testID="quick-look-editor"
      ref={(ref) => { editor = ref; }}
      onScroll={onScroll}
      value={props.content}
      language={props.language}
      readOnly
      lineNumbers
      softWrap={previewCodeWrap()}
      folding
      indentGuides
      activeLine={false}
      scrollBeyondLastLine={false}
      fontSize={12.5}
      lineHeight={19}
      class="flex-1"
    />
  );
}
