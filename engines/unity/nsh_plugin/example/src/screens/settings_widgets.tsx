/**
 * Shared settings controls of the Flutter playground (`settings_widgets.dart`):
 * the slider tile, the switch tile, the hitbox segmented button, the color hex
 * tile with its preset picker dialog, and the exposed dropdown tile.
 */
import { signal, View } from "nsh";
import {
  Dialog,
  ExposedDropdown,
  Icon,
  ListItem,
  SegmentedButton,
  Slider,
  Switch,
  TextField,
  iconData,
  iconName,
  useMaterialTheme,
  type IconSource,
} from "nsh-material";
import { COLOR_PRESETS, normalizeHexColor, parseHexColor, type HitboxTier } from "../models/example_settings";
import { ICONS } from "../icons";
import { ThemedText } from "../widgets/headers";

const HITBOX_SIZE_OPTIONS = [
  { id: "0", label: "Small" },
  { id: "1", label: "Medium" },
  { id: "2", label: "Large" },
];

function swatchColor(hex: string): string {
  const parsed = parseHexColor(hex);
  return parsed ? "#" + parsed : "#808080";
}

/** The Flutter `_SliderTile`: icon/title/subtitle/display row over a slider. */
export function SliderTile(props: {
  icon: IconSource;
  title: string;
  subtitle?: string;
  value: number;
  min: number;
  max: number;
  divisions: number;
  display: string;
  onChange: (value: number) => void;
  testID?: string;
}) {
  const md = useMaterialTheme();
  return (
    <View style={{ marginBottom: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <Icon
          name={iconName(props.icon)}
          icon={iconData(props.icon)}
          size={24}
          color={md.sys.color.onSurfaceVariant()}
        />
        <View style={{ flex: 1 }}>
          <ThemedText role="bodyLarge">{props.title}</ThemedText>
          <If when={props.subtitle !== undefined}>
            <ThemedText role="bodySmall" color={md.sys.color.outline()}>
              {props.subtitle}
            </ThemedText>
          </If>
        </View>
        <ThemedText
          role="bodyLarge"
          testID={props.testID ? `${props.testID}-value` : undefined}
        >
          {props.display}
        </ThemedText>
      </View>
      <Slider
        value={props.value}
        min={props.min}
        max={props.max}
        step={(props.max - props.min) / props.divisions}
        onChange={(value) => props.onChange(value)}
        labeled
        accessibilityLabel={props.title}
        testID={props.testID}
      />
    </View>
  );
}

/** The Flutter `SwitchListTile` rows of the settings screen. */
export function SwitchListTile(props: {
  title: string;
  subtitle?: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  testID?: string;
}) {
  const md = useMaterialTheme();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 8 }}>
      <View style={{ flex: 1 }}>
        <ThemedText role="bodyLarge">{props.title}</ThemedText>
        <If when={props.subtitle !== undefined}>
          <ThemedText role="bodySmall" color={md.sys.color.outline()}>
            {props.subtitle}
          </ThemedText>
        </If>
      </View>
      <Switch
        checked={props.checked}
        onChange={(next) => props.onChange(next)}
        accessibilityLabel={props.title}
        testID={props.testID}
      />
    </View>
  );
}

/** The Flutter `HitboxSizeTile`: Small/Medium/Large segmented button. */
export function HitboxSizeTile(props: {
  title: string;
  value: HitboxTier;
  onChange: (value: HitboxTier) => void;
  testID?: string;
}) {
  return (
    <View style={{ marginBottom: 8 }}>
      <ThemedText role="bodyLarge">{props.title}</ThemedText>
      <View style={{ height: 6 }} />
      <SegmentedButton
        options={HITBOX_SIZE_OPTIONS}
        value={[String(props.value)]}
        onChange={(next) => props.onChange(Number(next[0]) as HitboxTier)}
        label={props.title}
        testID={props.testID}
      />
    </View>
  );
}

/** The Flutter `ColorHexTile`: list row plus the preset/hex picker dialog. */
export function ColorHexTile(props: {
  title: string;
  hex: string;
  onChange: (hex: string) => void;
  testID?: string;
}) {
  const md = useMaterialTheme();
  const open = signal(false);
  const draft = signal(props.hex);

  const apply = () => {
    const value = normalizeHexColor(draft());
    if (value) props.onChange(value);
    open.set(false);
  };

  return (
    <>
      <ListItem
        headline={props.title}
        supporting={props.hex}
        leading={
          <View
            style={{
              width: 32,
              height: 32,
              borderRadius: 16,
              backgroundColor: swatchColor(props.hex),
              borderWidth: 1,
              borderColor: "#33FFFFFF",
            }}
          />
        }
        trailing={ICONS.palette}
        onPress={() => {
          draft.set(props.hex);
          open.set(true);
        }}
        testID={props.testID}
      />
      <Dialog
        open={open()}
        onDismiss={() => open.set(false)}
        headline={props.title}
        testID="color-dialog"
        confirm={{ label: "Apply", onPress: apply }}
        dismiss={{ label: "Cancel", onPress: () => open.set(false) }}
      >
        <View style={{ flexDirection: "column" }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Each of={COLOR_PRESETS} key={(preset) => preset}>
              {(preset, index) => (
                <View
                  onPress={() => {
                    props.onChange(preset());
                    open.set(false);
                  }}
                  testID={`color-preset-${index()}`}
                  style={{
                    width: 36,
                    height: 36,
                    borderRadius: 18,
                    backgroundColor: swatchColor(preset()),
                    borderWidth: preset().toUpperCase() === props.hex.toUpperCase() ? 3 : 1,
                    borderColor:
                      preset().toUpperCase() === props.hex.toUpperCase()
                        ? md.sys.color.primary()
                        : "#40FFFFFF",
                  }}
                />
              )}
            </Each>
          </View>
          <View style={{ height: 12 }} />
          <TextField
            label="Hex (#RRGGBB)"
            value={draft()}
            onChange={(e) => draft.set(e.value.replace(/[^#0-9A-Fa-f]/g, ""))}
            testID="color-hex-input"
          />
        </View>
      </Dialog>
    </>
  );
}

/** The Flutter `EnumDropdownTile`: an exposed dropdown with a bottom margin. */
export function EnumDropdownTile(props: {
  label: string;
  value: string;
  options: string[];
  onChange: (value: string) => void;
  testID?: string;
}) {
  return (
    <ExposedDropdown
      label={props.label}
      value={props.value}
      options={props.options}
      onChange={(value) => props.onChange(value)}
      testID={props.testID}
      style={{ marginBottom: 8 }}
    />
  );
}
