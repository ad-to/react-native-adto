import * as React from 'react';
import { Platform, processColor, type StyleProp, type ViewStyle } from 'react-native';
import { Dectog } from './Dectog';

export type DectogPasteButtonProps = {
  style?: StyleProp<ViewStyle>;
  /** Default 'iconAndLabel'. */
  displayMode?: 'iconAndLabel' | 'iconOnly' | 'labelOnly';
  /** Default 'capsule'. */
  cornerStyle?: 'capsule' | 'dynamic' | 'fixed' | 'large' | 'medium' | 'small';
  backgroundColor?: string;
  foregroundColor?: string;
  /** Called with what was pasted, after the SDK sent it as a claim. */
  onPaste?: (url: string) => void;
};

type NativeProps = Omit<DectogPasteButtonProps, 'backgroundColor' | 'foregroundColor' | 'onPaste'> & {
  backgroundColor?: number | null;
  foregroundColor?: number | null;
  onPaste?: (event: { nativeEvent: { url: string } }) => void;
};

let NativeView: React.ComponentType<NativeProps> | null | undefined;

function nativeView(): React.ComponentType<NativeProps> | null {
  if (NativeView === undefined) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const expo = require('expo') as { requireNativeView?: (module: string, view?: string) => React.ComponentType<NativeProps> };
      NativeView = expo.requireNativeView?.('Dectog') ?? null;
    } catch {
      NativeView = null;
    }
  }
  return NativeView;
}

const color = (c: string | undefined) => {
  if (c == null) return null;
  const v = processColor(c);
  return typeof v === 'number' ? v : null;
};

/**
 * Apple's `UIPasteControl` (iOS 16+) wired to DecTog: a tap reads the
 * pasteboard without the system "Allow paste" alert (the tap is the
 * consent) and, when it holds a DecTog link that names a click, the SDK
 * sends it as a late claim (`paste_control`); an upgraded verdict arrives on
 * `onAppInstalled`. Use it on an onboarding or "I have an invite link"
 * screen. It fills the frame you give it; renders nothing on Android, the
 * web and iOS 15.
 */
export function DectogPasteButton(props: DectogPasteButtonProps): React.ReactElement | null {
  const View = Platform.OS === 'ios' ? nativeView() : null;
  if (!View) return null;
  const { backgroundColor, foregroundColor, onPaste, ...rest } = props;
  return (
    <View
      {...rest}
      style={[{ width: 200, height: 44 }, rest.style]}
      backgroundColor={color(backgroundColor)}
      foregroundColor={color(foregroundColor)}
      onPaste={(event) => {
        const url = event.nativeEvent?.url;
        if (typeof url !== 'string' || !url) return;
        Dectog.handlePastedUrl(url);
        onPaste?.(url);
      }}
    />
  );
}
