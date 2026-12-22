// 中にリンクを持てる、押せる要素（記録の行と吹き出し）。button の中のリンクは、Firefox では押せず、Chrome では飛んだうえに button も押されるので、
// button ではなく role="button" の要素にし（React Aria の usePress）、リンクから始まった押下（ポインターとキー）は onPress に渡さずに捨てる。
import { type ReactNode, useRef } from "react";
import { usePress } from "react-aria";

export type PressableProps = {
  className?: string;
  onPress: () => void;
  "aria-current"?: boolean;
  children: ReactNode;
};

export function Pressable({ className, onPress, children, ...rest }: PressableProps) {
  // 今の押下がリンクから始まったか。押し始め（pointerdown・keydown）ごとに決め直す
  const fromLink = useRef(false);
  const mark = (e: { target: EventTarget }) => {
    fromLink.current = e.target instanceof Element && !!e.target.closest("a[href]");
  };
  const { pressProps } = usePress({
    onPress: () => {
      if (!fromLink.current) onPress();
    },
  });
  return (
    <div
      {...pressProps}
      onPointerDownCapture={mark}
      onKeyDownCapture={mark}
      className={className}
      role="button"
      tabIndex={0}
      aria-current={rest["aria-current"] || undefined}
    >
      {children}
    </div>
  );
}
