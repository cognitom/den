// 担当を増やすシートと、おいとまの確認。
// - シートは画面の下から出す（どの幅でも）。上に「<メインの表示名> に担当を増やす」と閉じるボタン、その下に名前・引き継ぎ元・説明・「キャンセル」「担当を増やす」。
//   グループが 2 つ以上あれば「担当を増やす」を分割ボタンにし、右端の ▾ でグループを選んで増やす。
// - 引き継ぎ元があれば、送ったらすぐ閉じ（den は引き継ぎ元に日記を頼み、届いてから担当を起こす）、頼めたら知らせる。断られたら開き直して理由を出す。
//   なければ、増やせたら閉じて知らせる。書きかけの名前と引き継ぎ元は、閉じても残す（増やせたら消す）。
// - おいとまの確認は、1 列では下からのシート、列を並べる幅では真ん中のダイアログ。
import { type Dispatch, type FormEvent, type SetStateAction, useEffect, useRef, useState } from "react";
import { Button as AriaButton, Header, Heading, MenuSection } from "react-aria-components";
import type { Persona } from "./den.ts";
import { ChevronIcon, CloseIcon, DiaryIcon } from "./icons.tsx";
import { Button } from "./Button.tsx";
import { Dialog, DialogActions, DialogLead } from "./Dialog.tsx";
import { Menu, MenuItem, MenuSeparator } from "./Menu.tsx";
import { StateDot } from "./StateDot.tsx";
import { TextField } from "./TextField.tsx";
import { toast } from "./Toast.tsx";
import { type Wait, canFrom, fromChoices, fullName, roleLabel, splitProblem } from "./members-model.ts";
import type { PersonaRun } from "./members-data.ts";
import { failedText } from "./work-data.ts";
import styles from "./TeamSheet.module.css";

/** 書きかけ。name は担当の名前、from は引き継ぎ元の人格の id（なしは null）。main は書いたときのメイン（別のリポジトリに持ち越さない）。 */
export type Draft = { main: string | null; name: string; from: string | null };
export const EMPTY_DRAFT: Draft = { main: null, name: "", from: null };

/** 引き継ぎ元の名前。メインの絵文字と担当名（メインは「メイン」）。例: 🦊 デザイン、🦊 メイン。 */
const fromName = (p: Persona, main: Persona) => `${main.emoji} ${roleLabel(p)}`;

/* グループ。null は既定のプロファイル（~/.claude）で、名前では出さない。送るときは null を空の文字で表す。 */
const groupsOf = (groups: unknown): (string | null)[] => (Array.isArray(groups) && groups.length ? (groups as (string | null)[]) : [null]);
const gkey = (g: string | null) => g ?? "";
/** 選択肢のキー。React Aria は空の文字のキーを作り直すことがあるので、空でない値にする（既定は :default、ほかは g: を前に付ける。: はグループの名前にも人格の id にも入らない）。 */
const gid = (g: string | null) => (g === null ? ":default" : `g:${g}`);
/** 引き継ぎ元の「なし」のキー。 */
const NO_FROM = ":none";
const groupName = (g: string | null) => (g !== null && g !== undefined ? g : "指定なし");

export type SplitSheetProps = {
  isOpen: boolean;
  onClose: () => void;
  /** 開き直す（引き継ぎ元から増やして断られたとき）。 */
  onReopen: () => void;
  main: Persona;
  personas: Persona[];
  waits: Wait[];
  /** den のグループ（daemon.groups）。 */
  groups: unknown;
  draft: Draft;
  setDraft: Dispatch<SetStateAction<Draft>>;
  /** 人格の操作を送る（members-data.ts の usePersonaRun）。 */
  run: (r: PersonaRun) => Promise<unknown> | null;
  /** 送っている人格。 */
  busy: Set<string>;
};

export function SplitSheet({ isOpen, onClose: close0, onReopen, main, personas, waits, groups, draft, setDraft, run, busy }: SplitSheetProps) {
  const [err, setErr] = useState("");
  // 閉じるときは、出していたエラーも消す（×・キャンセル・増やせたときも。次に開いたときに古いエラーを出さない）
  const onClose = () => {
    setErr("");
    close0();
  };
  // 今のメインと、出しているか（送り終えたときに、別のリポジトリへ移っていたらシートを開き直さない）
  const mainNow = useRef(main.id);
  const openNow = useRef(isOpen);
  openNow.current = isOpen;
  const draftNow = useRef(draft);
  draftNow.current = draft;
  mainNow.current = main.id;
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);
  const sending = busy.has(main.id);
  const choices = fromChoices(personas, main.repo);
  // 選んでいる引き継ぎ元。選べなくなった（一覧から外れた、エラーになった）ら「なし」
  const from = (draft.from && choices.find((p) => p.id === draft.from && canFrom(p))) || null;
  const list = groupsOf(groups);
  const note = from ? `${fromName(from, main)} に日記を頼み、その日記を読んで始めます。担当への指示は、起動後にアプリから送ります。` : "担当への指示は、起動後にアプリから送ります。";

  const failed = (text: string) => {
    // 同じ文が続いても読み上げるよう、いったん消してから出し直す
    setErr("");
    requestAnimationFrame(() => setErr(text));
    document.getElementById("splitName")?.focus();
  };
  /** 増やす。group は ▾ で選んだグループ（undefined ならリポジトリの既定）。 */
  const send = async (group?: string | null) => {
    if (sending) return;
    const name = draft.name.trim();
    const problem = splitProblem(name, personas, waits, main.repo);
    if (problem) return failed(problem);
    const input: Record<string, unknown> = { repo: main.repo, name };
    if (from) input.from = from.id;
    // 既定のグループで増やすときは group を送らない。den がリポジトリの既定を使う
    if (group !== undefined) input.group = gkey(group);
    const where = group !== undefined && group !== null ? `（${group}）` : "";
    setErr("");
    if (from) {
      const sentMain = main.id;
      const call = run({ tool: "split", id: sentMain, input });
      if (!call) return;
      // 送れたときだけ閉じる（メインが操作の途中なら、シートを開いたまま何も送らない）
      onClose();
      try {
        await call;
      } catch (error) {
        const text = failedText(error, "担当の追加");
        // ほかのリポジトリへ移っていたら、シートは開かずに知らせるだけ
        if (!alive.current || mainNow.current !== sentMain) return toast(text);
        onReopen();
        return failed(text);
      }
      toast(`「${name}」を増やします。${roleLabel(from)} に日記を頼みました`);
      // 送り終える前にシートを開き直して名前を打ち直していたら、消さない
      const sent = draft;
      setDraft((d) => (d.main === sent.main && d.name === sent.name && d.from === sent.from ? { ...EMPTY_DRAFT, main: main.id } : d));
      return;
    }
    const sentMain = main.id;
    const sent = draft;
    const call = run({ tool: "split", id: sentMain, input });
    if (!call) return;
    // 送り終えたときに、同じメインのシートを開いたままか（閉じたか、ほかのリポジトリへ移っていたら、そのシートには触らない）
    const here = () => alive.current && mainNow.current === sentMain && openNow.current;
    try {
      await call;
    } catch (error) {
      const text = failedText(error, "担当の追加");
      // 閉じていたら、シートに文は出さず知らせるだけ
      return here() ? failed(text) : void toast(text);
    }
    toast(`${main.display_name} に「${name}」を増やしました${where}`);
    // 書きかけは、送った名前のままのときだけ消す
    setDraft((d) => (d.main === sent.main && d.name === sent.name && d.from === sent.from ? { ...EMPTY_DRAFT, main: sentMain } : d));
    // 閉じるのは、送ったシートを開いたまま、書きかけも送ったままのときだけ
    const d = draftNow.current;
    if (here() && d.main === sent.main && d.name === sent.name && d.from === sent.from) onClose();
  };
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void send();
  };
  const close = (open: boolean) => {
    if (!open) {
      onClose();
    }
  };

  return (
    <Dialog isOpen={isOpen} onOpenChange={close} shape="sheet" grab={false} aria-label={`${main.display_name} に担当を増やす`}>
      <div className={styles.shead}>
        <Heading slot="title" className={styles.stitle}>{`${main.display_name} に担当を増やす`}</Heading>
        <AriaButton className={styles.sclose} aria-label="閉じる" onPress={onClose}>
          <CloseIcon />
        </AriaButton>
      </div>
      <form className={styles.split} onSubmit={onSubmit} noValidate data-testid="split-form">
        <TextField
          label="担当の名前（20 文字まで）"
          placeholder="例: テスト担当"
          value={draft.name}
          onChange={(name) => setDraft({ ...draft, main: main.id, name })}
          maxLength={20}
          autoComplete="off"
          autoFocus
          isInvalid={!!err}
          errorMessage={err ? <span role="alert">{err}</span> : null}
          id="splitName"
        />
        <Menu
          label="引き継ぎ元"
          placement="top end"
          selectionMode="single"
          selectedKeys={[from ? from.id : NO_FROM]}
          disallowEmptySelection
          onSelectionChange={(keys) => {
            const key = keys === "all" ? NO_FROM : String([...keys][0] ?? NO_FROM);
            setDraft({ ...draft, main: main.id, from: key === NO_FROM ? null : key });
          }}
          trigger={
            <AriaButton className={styles.fromsel} id="splitFrom" isDisabled={sending}>
              <span className={styles.fic} aria-hidden="true">
                <DiaryIcon />
              </span>
              <span className={styles.fl}>引き継ぎ元</span>
              <span className={styles.fv}>{from ? fromName(from, main) : "なし"}</span>
              <span className={styles.fchev} aria-hidden="true">
                <ChevronIcon />
              </span>
            </AriaButton>
          }
        >
          <MenuItem id={NO_FROM} textValue="なし">
            <span className={styles.fn}>なし</span>
            <span className={styles.fs}>まっさらで始める</span>
          </MenuItem>
          <MenuSeparator />
          <MenuSection aria-label="日記を書いてもらう">
            <Header className={styles.mh}>日記を書いてもらう</Header>
            {choices.map((p) => (
              <MenuItem key={p.id} id={p.id} textValue={fromName(p, main)} isDisabled={!canFrom(p)}>
                <StateDot state={p.state} />
                <span className={styles.fn}>{fromName(p, main)}</span>
                {canFrom(p) && p.state === "offline" ? <span className={styles.fs}>オンにして頼む</span> : null}
              </MenuItem>
            ))}
          </MenuSection>
        </Menu>
        <p className={styles.note} id="splitNote">
          {note}
        </p>
        <div className={styles.btns}>
          <Button onPress={onClose}>キャンセル</Button>
          {list.length > 1 ? (
            <div className={styles.addsplit}>
              <Button tone="fill" type="submit" isDisabled={sending} className={styles.addgo}>
                担当を増やす
              </Button>
              <Menu
                label="グループ"
                placement="top end"
                onAction={(key) => void send(list.find((g) => gid(g) === key) ?? null)}
                trigger={
                  <AriaButton className={styles.addpick} id="splitPick" aria-label="グループを選んで担当を増やす" isDisabled={sending}>
                    <ChevronIcon />
                  </AriaButton>
                }
              >
                {list.map((g) => (
                  <MenuItem key={gid(g)} id={gid(g)} isDisabled={sending}>
                    {groupName(g)}
                  </MenuItem>
                ))}
              </Menu>
            </div>
          ) : (
            <Button tone="fill" type="submit" isDisabled={sending}>
              担当を増やす
            </Button>
          )}
        </div>
      </form>
    </Dialog>
  );
}

export type RetireDialogProps = {
  /** おいとまする担当。閉じていれば null。 */
  p: Persona | null;
  main: Persona | null;
  /** 列を並べる幅（真ん中のダイアログ）か。 */
  wide: boolean;
  busy: boolean;
  onClose: () => void;
  onRetire: (p: Persona) => void;
};

/** おいとまの確認。一覧から外れて元に戻せないこと、作業中の issue と、その issue のマージ権がメインに移ること、答えを待つ質問を取り下げること。 */
export function RetireDialog({ p, main, wide, busy, onClose, onRetire }: RetireDialogProps) {
  // 閉じていく間も、最後に出した担当で描く
  const last = useRef<Persona | null>(null);
  if (p) last.current = p;
  const shown = p ?? last.current;
  const to = main ? `メイン（${main.display_name}）` : "メイン";
  return (
    <Dialog isOpen={!!p} onOpenChange={(open) => !open && onClose()} shape={wide ? "dialog" : "sheet"} title={shown ? `${fullName(shown)} をおいとましますか` : ""}>
      <DialogLead>この担当は一覧から削除され、元に戻せません。</DialogLead>
      <ul className={styles.tlist}>
        <li>{`作業中の issue と、その issue のマージ権は、${to}に移ります`}</li>
        <li>答えを待つ質問は取り下げます</li>
      </ul>
      <DialogActions>
        <Button onPress={onClose}>キャンセル</Button>
        <Button tone="danger" isDisabled={busy} onPress={() => shown && onRetire(shown)} id="retireGo">
          おいとま
        </Button>
      </DialogActions>
    </Dialog>
  );
}
