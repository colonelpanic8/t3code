import { QrCode } from "@t3tools/shared/qrCode";
import { memo } from "react";
import { View } from "react-native";

interface Run {
  readonly x: number;
  readonly y: number;
  readonly length: number;
}

function darkRuns(code: QrCode): ReadonlyArray<Run> {
  const runs: Array<Run> = [];
  for (let y = 0; y < code.size; y += 1) {
    let start = -1;
    for (let x = 0; x <= code.size; x += 1) {
      const dark = x < code.size && code.getModule(x, y);
      if (dark && start === -1) start = x;
      if (!dark && start !== -1) {
        runs.push({ x: start, y, length: x - start });
        start = -1;
      }
    }
  }
  return runs;
}

const QUIET_MODULES = 2;

/** A QR code drawn black on white whatever the theme, since scanners expect that contrast. */
export const QrCodeView = memo(function QrCodeView(props: {
  readonly value: string;
  readonly size: number;
  readonly accessibilityLabel: string;
}) {
  const code = QrCode.encodeText(props.value, QrCode.Ecc.LOW);
  // Whole pixels per module: fractional ones leave hairlines between runs.
  const module = Math.max(1, Math.floor(props.size / (code.size + QUIET_MODULES * 2)));
  const side = module * (code.size + QUIET_MODULES * 2);
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={props.accessibilityLabel}
      style={{ width: side, height: side, backgroundColor: "#fff" }}
    >
      {darkRuns(code).map((run) => (
        <View
          key={`${run.x}:${run.y}`}
          style={{
            position: "absolute",
            left: (run.x + QUIET_MODULES) * module,
            top: (run.y + QUIET_MODULES) * module,
            width: run.length * module,
            height: module,
            backgroundColor: "#000",
          }}
        />
      ))}
    </View>
  );
});
