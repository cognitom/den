// 会議と共有のメモリの画面（レールの「⚙ 設定」のメニューの「会議と共有のメモリ」で、本文の代わりに開く。history.ts の openSettings）。
// - 会議の段: 頻度（手動・毎日・毎週・毎月）を選ぶ部品（Seg）で選び、前回の日時と結果、次回の目安を出す。頻度が手動のときだけ、次回の行の右に「今すぐ開く」。
//   会議の間は、次回の右に回るアイコンと「開いています」（始まってからの時間）を出し、頻度は押せなくする。段の最後に「メモリの容量」（− と ＋ で 1 ずつ替える）。
// - 共有のメモリの段: 項目をタイトル・要点の 1 行で並べ、行の右端にコアルールの星（★ がコアルール、☆ がそれ以外）。行を押すとその場で下に開き、種類・元の人格・上げた日と内容を出す。
//   見出しの右端に、項目の MEMORY.md の行の合計の字数と、項目の数（den のルールは数えない）。
// - den のルールの段: den の同梱ルールを同じ形の行で並べる。右端は星の代わりに鍵のアイコンで、書き換えられない。den が返さなければ段を出さない。
// 様子と操作は meeting-data.ts（App が 1 回だけ作る）。画面はカードの盤（Board.tsx）に置く。
import { Button as AriaButton, ToggleButton } from "react-aria-components";
import { Board, Empty, Failed, Group, Row, Sec } from "./Board.tsx";
import { Button } from "./Button.tsx";
import { BulletsIcon, ChevronIcon, ClockIcon, LockIcon, MinusIcon, PlayIcon, PlusIcon, ReloadIcon, RightIcon, StarIcon, TagIcon } from "./icons.tsx";
import type { MeetingState } from "./meeting-data.ts";
import type { Persona } from "./den.ts";
import { fullName } from "./members-model.ts";
import { Seg, SegItem } from "./Seg.tsx";
import { type Frequency, type Meeting, type MemoryItem, CAPACITY_MAX, FREQUENCIES, dateOnly, lastOf, memoryParas, nextText, sinceStart, typeText, usageText } from "./settings-model.ts";
import { Spin } from "./Spin.tsx";
import { useTick } from "./tick.ts";
import styles from "./MeetingView.module.css";

export function MeetingView({ m, personas }: { m: MeetingState; personas: Persona[] | null }) {
  // 「n 分前から」と「まもなく」は、開いている間 30 秒ごとに描き直して進める
  useTick();
  return (
    <Board id="meeting" title="会議と共有のメモリ" backId="meetingBack" testId="meeting">
      <Sec id="meetingSec">会議</Sec>
      <MeetingSection m={m} />
      <MemorySection m={m} personas={personas} />
      <RulesSection m={m} personas={personas} />
    </Board>
  );
}

function MeetingSection({ m }: { m: MeetingState }) {
  const d = m.meeting;
  const err = m.meetingErr && !m.meetingLoading ? <Failed text={m.meetingErr} onRetry={m.retryMeeting} /> : null;
  if (!d) return err ?? <Empty>読み込んでいます…</Empty>;
  const busy = m.busy;
  const freq = busy && "frequency" in busy ? busy.frequency : d.frequency;
  const locked = !!d.running || !!busy;
  const last = lastOf(d);
  return (
    <>
      {err}
      <Group>
        <Row id="meetingFreqRow" className={styles.freqHead} icon={<TagIcon tag="talk" />} name="頻度" nameId="meetingFreqLabel" />
        <div className={styles.freq} id="meetingFreq" data-off={d.running ? "" : undefined} aria-busy={busy && "frequency" in busy ? true : undefined}>
          <Seg label="頻度" selected={freq} onSelect={(k: Frequency) => m.setFrequency(k)} isDisabled={locked} className={styles.seg}>
            {FREQUENCIES.map(([k, label]) => (
              <SegItem key={k} id={k} data-meeting-freq={k}>
                {label}
              </SegItem>
            ))}
          </Seg>
        </div>
        <Row id="meetingLast" className={styles.afterFreq} icon={<ClockIcon />} name="前回" sub={last.sub}>
          {last.value}
        </Row>
        <Row id="meetingNextRow" icon={<ReloadIcon />} name="次回" valId={!d.running && d.frequency !== "manual" ? "meetingNext" : undefined}>
          <Next m={m} d={d} />
        </Row>
        <Capacity m={m} d={d} />
      </Group>
    </>
  );
}

/** 次回の行の右。会議の間は回るアイコンと「開いています」、手動なら「今すぐ開く」、ほかは目安の日。 */
function Next({ m, d }: { m: MeetingState; d: Meeting }) {
  if (d.running) {
    return (
      <span className={styles.run} id="meetingRunning" role="status">
        <Spin className={styles.runSpin} />
        <span>開いています</span>
        <span className={styles.since}>{sinceStart(d.running.started_at)}</span>
      </span>
    );
  }
  if (d.frequency === "manual") {
    const opening = !!(m.busy && "open" in m.busy);
    return (
      <Button className={styles.openNow} id="meetingOpenNow" isDisabled={!!m.busy && !opening} isPending={opening} onPress={m.openNow}>
        {opening ? <Spin className={styles.openSpin} /> : <PlayIcon />}
        <span>今すぐ開く</span>
      </Button>
    );
  }
  return nextText(d);
}

/** メモリの容量の行。右に − ・値・＋ の 3 つに区切った枠。容量を持たない den では出さない。 */
function Capacity({ m, d }: { m: MeetingState; d: Meeting }) {
  if (d.memory_capacity === null) return null;
  const cap = d.memory_capacity + m.cap;
  return (
    <Row id="meetingCapRow" icon={<BulletsIcon />} name="メモリの容量" nameId="meetingCapLabel">
      <span className={styles.cap} id="meetingCap" role="group" aria-labelledby="meetingCapLabel">
        <AriaButton className={styles.step} aria-label="減らす" data-meeting-cap="-1" isDisabled={cap <= 0} onPress={() => m.stepCapacity(-1)}>
          <MinusIcon />
        </AriaButton>
        <output className={styles.capValue} id="meetingCapValue" aria-live="polite">
          {cap}
        </output>
        <AriaButton className={styles.step} aria-label="増やす" data-meeting-cap="1" isDisabled={cap >= CAPACITY_MAX} onPress={() => m.stepCapacity(1)}>
          <PlusIcon />
        </AriaButton>
      </span>
    </Row>
  );
}

/** 元の人格の字。一覧にいれば「🦊 den/デザイン」、いなければリポジトリの短縮名。 */
function fromText(from: MemoryItem["from"], personas: Persona[] | null): string | null {
  if (!from) return null;
  const p = from.persona ? personas?.find((x) => x.id === from.persona) : undefined;
  if (!p) return from.repo ?? null;
  const emoji = (personas?.find((x) => x.repo === p.repo && !x.role) ?? p).emoji;
  return emoji ? `${emoji} ${fullName(p)}` : fullName(p);
}

/** 開いた項目の内容。種類・元の人格・上げた日の 1 行と、本文。 */
function Opened({ m, item, rule, personas }: { m: MeetingState; item: MemoryItem; rule: boolean; personas: Persona[] | null }) {
  const from = rule ? null : fromText(item.from, personas);
  const meta = rule ? [] : [typeText(item.type), from && `${from} から`, typeof item.created_at === "number" && Number.isFinite(item.created_at) ? `${dateOnly(item.created_at)} に上げた` : null].filter(Boolean);
  const b = m.bodies.get(item.key);
  const body = !b || b.loading ? (
    <p className={styles.wait} role="status">読み込んでいます…</p>
  ) : b.error ? (
    <div className={`${styles.wait} ${styles.bad}`} role="alert">
      <span>{b.error}</span>
      <Button small onPress={() => m.retryBody(item.key)}>読み直す</Button>
    </div>
  ) : (
    <div className={styles.md}>
      {b.text?.trim() ? (
        memoryParas(b.text).map((p, i) => (
          <p key={i}>{p.map((s, j) => (s.bold ? <b key={j}>{s.text}</b> : s.text))}</p>
        ))
      ) : (
        <p className={styles.wait}>本文はありません</p>
      )}
    </div>
  );
  return (
    <div className={styles.open} id={`smOpen-${item.key}`} data-testid="memory-open">
      {meta.length ? <p className={styles.meta}>{meta.join(" · ")}</p> : null}
      {body}
    </div>
  );
}

/** 1 行。左に開くアイコン、タイトルと要点、右にコアルールの星。den のルール（rule）は、星の代わりに鍵のアイコン（押せない）。 */
function ItemRow({ m, item, rule, personas }: { m: MeetingState; item: MemoryItem; rule: boolean; personas: Persona[] | null }) {
  const open = m.opened === item.key;
  const title = item.title || item.name;
  const core = item.core === true;
  return (
    <>
      <div className={styles.item} data-sm-name={item.key} data-testid={rule ? "rule-row" : "memory-row"}>
        <AriaButton className={styles.hit} aria-expanded={open} data-sm-row={item.key} onPress={() => m.toggleOpen(item.key)}>
          <span className={styles.chev} aria-hidden="true">
            {open ? <ChevronIcon /> : <RightIcon />}
          </span>
          <span className={styles.text}>
            <span className={styles.title}>{title}</span>
            {item.description ? <span className={styles.desc}>{item.description}</span> : null}
          </span>
        </AriaButton>
        {rule ? (
          <span className={styles.lock} title="den のルール（書き換えられません）" aria-hidden="true">
            <LockIcon />
          </span>
        ) : (
          <ToggleButton
            className={styles.star}
            isSelected={core}
            aria-label={`${title} をコアルールにする`}
            isDisabled={!!m.coreBusy}
            data-busy={m.coreBusy === item.name ? "" : undefined}
            data-sm-core={item.name}
            onChange={() => m.toggleCore(item.name)}
          >
            <StarIcon filled={core} />
          </ToggleButton>
        )}
      </div>
      {open ? <Opened m={m} item={item} rule={rule} personas={personas} /> : null}
    </>
  );
}

function MemorySection({ m, personas }: { m: MeetingState; personas: Persona[] | null }) {
  const items = m.items;
  const err = m.listErr && !m.listLoading ? <Failed text={m.listErr} onRetry={m.retryList} /> : null;
  const list = !items ? (err ? null : <Empty>読み込んでいます…</Empty>)
    : items.length ? <Group id="smList">{items.map((i) => <ItemRow key={i.key} m={m} item={i} rule={false} personas={personas} />)}</Group>
    : <Empty id="smEmpty">まだ共有のメモリはありません。会議で上げると、ここに並びます</Empty>;
  return (
    <>
      <Sec id="smSec" end={items ? <span id="smUsage">{usageText(items)}</span> : undefined}>
        共有のメモリ
      </Sec>
      {err}
      {list}
    </>
  );
}

/** den のルールの段。共有のメモリと同じ形の行で、右端は鍵のアイコン。見出しに数は出さない。den が返さなければ出さない。 */
function RulesSection({ m, personas }: { m: MeetingState; personas: Persona[] | null }) {
  if (!m.items || !m.rules.length) return null;
  return (
    <>
      <Sec id="smRulesSec">den のルール</Sec>
      <Group id="smRules">
        {m.rules.map((r) => (
          <ItemRow key={r.key} m={m} item={r} rule personas={personas} />
        ))}
      </Group>
    </>
  );
}
