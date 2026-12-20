// 選ぶ部品（Seg.tsx）の状態。
import type { Story } from "@ladle/react";
import { useState } from "react";
import { Seg, SegItem } from "./Seg.tsx";
import { Board, Cell, Row, pressedButton } from "./story.tsx";

function Live() {
  const [tab, setTab] = useState<"plan" | "done">("plan");
  return (
    <Seg label="段階" selected={tab} onSelect={setTab}>
      <SegItem id="plan">プラン</SegItem>
      <SegItem id="done">完了</SegItem>
    </Seg>
  );
}

const freq = (selected: string, opts: { pressed?: string; disabled?: boolean; off?: string } = {}) => (
  <Seg label="頻度" selected={selected} onSelect={() => {}} isDisabled={opts.disabled}>
    {[
      ["off", "オフ"],
      ["day", "毎日"],
      ["week", "毎週"],
      ["month", "毎月"],
    ].map(([id, text]) => (
      <SegItem key={id} id={id!} render={opts.pressed === id ? pressedButton : undefined} isDisabled={opts.off === id}>
        {text}
      </SegItem>
    ))}
  </Seg>
);

export const Segs: Story = () => (
  <Board title="選ぶ部品">
    <Row label="2 つ">
      <Cell label="押して選ぶ">
        <Live />
      </Cell>
    </Row>
    <Row label="4 つ">
      <Cell label="選んだ">{freq("day")}</Cell>
      <Cell label="押した">{freq("day", { pressed: "week" })}</Cell>
      <Cell label="1 つ使えない">{freq("day", { off: "month" })}</Cell>
      <Cell label="使えない">{freq("day", { disabled: true })}</Cell>
    </Row>
  </Board>
);
Segs.storyName = "選ぶ部品";
