/**
 * Shared text headers of the Flutter playground screens: the `displaySmall`
 * screen title, the primary-colored `titleMedium` section header
 * (`_SectionHeader`), and the outline-colored "Bridge host" label.
 */
import type { JSX } from "nsh";
import { Text, View } from "nsh";
import { typeStyleFrom, useMaterialTheme, type TypeRole } from "nsh-material";

/** A themed text: the type role's style plus the caller's overrides, read reactively. */
export function ThemedText(props: {
  role?: TypeRole;
  color?: string | ((md: ReturnType<typeof useMaterialTheme>) => string);
  weight?: string | number;
  children?: JSX.Element | string | number;
  style?: object;
  testID?: string;
  numberOfLines?: number;
}) {
  const md = useMaterialTheme();
  const role = props.role ?? "bodyMedium";
  return (
    <Text
      testID={props.testID}
      style={[
        typeStyleFrom(md, role),
        {
          color: typeof props.color === "function" ? props.color(md) : (props.color ?? md.sys.color.onSurface()),
          fontWeight: props.weight,
        },
        props.numberOfLines !== undefined ? { numberOfLines: props.numberOfLines } : null,
        props.style,
      ]}
    >
      {props.children}
    </Text>
  );
}

/** The screen's headline (`Theme.of(context).textTheme.displaySmall`). */
export function ScreenTitle(props: { children: string; role?: TypeRole; testID?: string }) {
  return (
    <ThemedText role={props.role ?? "displaySmall"} color={(md) => md.sys.color.onSurface()} testID={props.testID}>
      {props.children}
    </ThemedText>
  );
}

/** A section header in the primary color (`_SectionHeader`). */
export function SectionHeader(props: { children: string; testID?: string }) {
  return (
    <View style={{ paddingBottom: 8, paddingTop: 4 }}>
      <ThemedText role="titleMedium" color={(md) => md.sys.color.primary()} testID={props.testID}>
        {props.children}
      </ThemedText>
    </View>
  );
}

/** The "Bridge host" label above the bridge-only settings (`_BridgeOnlyHeader`). */
export function BridgeOnlyHeader(props: { title: string }) {
  return (
    <View style={{ paddingTop: 12, paddingBottom: 8 }}>
      <ThemedText role="labelLarge" color={(md) => md.sys.color.outline()}>
        {props.title}
      </ThemedText>
    </View>
  );
}
