// スイッチ（Switch.tsx）の色と状態。
import type { Story } from "@ladle/react";
import { useState } from "react";
import { Switch } from "./Switch.tsx";
import { Board, Cell, Row } from "./story.tsx";

/** つまみの中のアイコンの見本（マージ権の鍵）。 */
const Key = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="5.5" cy="8" r="2.5" />
    <path d="M8 8h6M12 8v2" />
  </svg>
);

function Live() {
  const [on, setOn] = useState(false);
  return (
    <Switch isSelected={on} onChange={setOn}>
      通知を受け取る
    </Switch>
  );
}

function States({ tone, icon }: { tone?: "accent" | "ok"; icon?: boolean }) {
  const props = { tone, icon: icon ? <Key /> : undefined };
  return (
    <>
      <Cell label="オフ">
        <Switch {...props} aria-label="オフ" />
      </Cell>
      <Cell label="オン（選んだ）">
        <Switch {...props} aria-label="オン" isSelected />
      </Cell>
      <Cell label="使えない">
        <Switch {...props} aria-label="使えない" isDisabled />
      </Cell>
      <Cell label="使えない（オン）">
        <Switch {...props} aria-label="使えない（オン）" isSelected isDisabled />
      </Cell>
    </>
  );
}

export const Switches: Story = () => (
  <Board title="スイッチ">
    <Row label="ふつう">
      <States />
    </Row>
    <Row label="ok の色">
      <States tone="ok" />
    </Row>
    <Row label="つまみにアイコン">
      <States icon />
    </Row>
    <Row label="つまみにアイコン（ok の色）">
      <States tone="ok" icon />
    </Row>
    <Row label="名前つき">
      <Cell label="押して替える">
        <Live />
      </Cell>
    </Row>
  </Board>
);
Switches.storyName = "スイッチ";
