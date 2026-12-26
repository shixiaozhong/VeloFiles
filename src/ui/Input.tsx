import { textMetrics } from "./typography";
import type { InputRef } from "nsh";
import { Input as ThemedInput } from "shadcn-nsh/input";
import { Field as ThemedField, FieldLabel, FieldDescription, FieldError } from "shadcn-nsh/field";

export function Input(props: {
  embedded?: boolean;
  value: string;
  onChange: (value: string) => void;
  onSubmit?: () => void;
  onFocus?: () => void;
  onBlur?: () => void;
  placeholder?: string;
  accessibilityLabel?: string;
  invalid?: boolean;
  autoFocus?: boolean;
  selectTextOnFocus?: boolean;
  multiline?: boolean;
  submitBehavior?: "submit" | "blurAndSubmit" | "newline";
  scrollbar?: boolean;
  returnKeyType?: "next" | "done" | "search";
  testID?: string;
  class?: string;
  ref?: (input: InputRef) => void;
}) {
  return (
    <ThemedInput
      variant={props.embedded ? "ghost" : "default"}
      size={props.embedded ? "sm" : "md"}
      style={{ ...textMetrics("control"), ...(props.embedded && { paddingHorizontal: 2, paddingVertical: 0 }) }}
      focusStyle={props.embedded ? {
        // The containing bar owns the focus indicator.
        borderColor: "transparent",
        borderBottomWidth: 0,
        outlineWidth: 0,
      } : undefined}
      ref={props.ref}
      value={props.value}
      onValueChange={(value) => props.onChange(value)}
      onSubmit={() => props.onSubmit?.()}
      onFocus={props.onFocus}
      onBlur={props.onBlur}
      placeholder={props.placeholder}
      accessibilityLabel={props.accessibilityLabel ?? props.placeholder}
      invalid={props.invalid}
      autoFocus={props.autoFocus}
      selectTextOnFocus={props.selectTextOnFocus}
      multiline={props.multiline}
      submitBehavior={props.submitBehavior}
      scrollbar={props.scrollbar}
      returnKeyType={props.returnKeyType}
      testID={props.testID}
      class={props.class}
    />
  );
}

export function Field(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string | null;
  help?: string;
  placeholder?: string;
  masked?: boolean;
  selectTextOnFocus?: boolean;
  returnKeyType?: "next" | "done";
  onSubmit?: () => void;
  testID?: string;
  ref?: (input: InputRef) => void;
}) {
  return (
    <ThemedField invalid={!!props.error}>
      <FieldLabel>{props.label}</FieldLabel>
      <ThemedInput
        ref={props.ref}
        value={props.value}
        onValueChange={(value) => props.onChange(value)}
        onSubmit={() => props.onSubmit?.()}
        placeholder={props.placeholder}
        masked={props.masked}
        style={textMetrics("control")}
        selectTextOnFocus={props.selectTextOnFocus}
        accessibilityLabel={props.label}
        invalid={!!props.error}
        returnKeyType={props.returnKeyType}
        testID={props.testID}
      />
      <If when={props.error}>
        {(message) => <FieldError>{message()}</FieldError>}
      </If>
      <If when={!props.error && props.help}>
        {(help) => <FieldDescription>{help()}</FieldDescription>}
      </If>
    </ThemedField>
  );
}
