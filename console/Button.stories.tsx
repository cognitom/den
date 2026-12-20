// ボタン（Button.tsx）の種類と状態。
import type { Story } from "@ladle/react";
import { Button, type ButtonTone } from "./Button.tsx";
import { Board, Cell, Row, pressedButton } from "./story.tsx";

const TONES: { tone: ButtonTone; label: string; text: string }[] = [
  { tone: "fill", label: "塗り", text: "追加" },
  { tone: "outline", label: "枠", text: "やめる" },
  { tone: "text", label: "文字だけ", text: "オフにする" },
  { tone: "danger", label: "危険", text: "おいとま" },
];

function Tones({ small = false }: { small?: boolean }) {
  return (
    <>
      {TONES.map(({ tone, label, text }) => (
        <Row key={tone} label={label}>
          <Cell label="ふつう">
            <Button tone={tone} small={small}>{text}</Button>
          </Cell>
          <Cell label="押した">
            <Button tone={tone} small={small} render={pressedButton}>{text}</Button>
          </Cell>
          <Cell label="使えない">
            <Button tone={tone} small={small} isDisabled>{text}</Button>
          </Cell>
        </Row>
      ))}
    </>
  );
}

export const Buttons: Story = () => (
  <>
    <Board title="ボタン">
      <Tones />
    </Board>
    <Board title="低いボタン（small）">
      <Tones small />
    </Board>
  </>
);
Buttons.storyName = "ボタン";
