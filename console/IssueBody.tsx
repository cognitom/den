// issue と PR の本文。
// - 本文は GitHub が描いた HTML を整えたもの（issue-body.js の bodyHtml）をそのまま差し込む。本文の中の # のリンクは本文の中で動かす（bodyClick）。
// - 画像か動画が読み込めなかったら、本文が古ければ 1 回だけ読み直し（添付の URL の期限が切れただけなら、読み直した本文で出る）、ほかは「画像: <説明>」の字に替える（mediaFailed）。
// - PR の本文（ClippedBody）は画面の高さの 1/3 までにし、超えるときだけ下に「続きを表示」を出す。閉じた枠の中だけがずれたら（本文の中の見出しへのリンク、ページ内の検索）、
//   隠れているリンクにキーでフォーカスが移ったら、本文を開く。
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "react-aria-components";
import { bodyClick, mediaBroken, mediaFailed } from "./issue-body.js";
import { ChevronIcon } from "./icons.tsx";
import type { useIssueBody } from "./issue-data.ts";
import { Spin } from "./Spin.tsx";
import styles from "./IssueBody.module.css";

type Body = ReturnType<typeof useIssueBody>;

/** 本文の段。読み中、読めない、本文なし、本文。 */
export function BodyMarkdown({ body, id }: { body: Body; id?: string }) {
  const el = useRef<HTMLDivElement | null>(null);
  // 画像のために読み直した本文は、同じ HTML でも 1 回だけ作り直す（読み込めなかった画像を読み込み直す）。
  // failedAt は画像が読めなかったときの本文の readAt で、それより新しい本文が届いたら、その readAt で作り直す（made）。
  // 作り直した後に届く本文（ふだんの読み直し）では作り直さない（開いた details を閉じず、画像を読み直さない）
  const [failedAt, setFailedAt] = useState<number | null>(null);
  const [made, setMade] = useState<string>("body");
  const latest = useRef(body);
  latest.current = body;
  const html = body.data?.html ?? "";
  const readAt = body.data?.readAt ?? null;
  if (failedAt !== null && readAt !== null && readAt > failedAt) {
    setFailedAt(null);
    setMade(`img:${readAt}`);
  }
  // 作り直した要素にも受け口を付け直す
  useEffect(() => {
    const box = el.current;
    if (!box) return;
    const onError = (e: Event) => {
      const m = e.target;
      if (!(m instanceof HTMLImageElement || m instanceof HTMLVideoElement)) return;
      // 読み直しを頼めたら、今の本文の readAt を覚えて新しい本文を待つ（同じ HTML では作り直さない）
      const at = latest.current.data?.readAt ?? null;
      if (latest.current.refresh() && at !== null) setFailedAt((was) => was ?? at);
      else mediaFailed(m);
    };
    box.addEventListener("error", onError, true);
    box.addEventListener("click", bodyClick);
    return () => {
      box.removeEventListener("error", onError, true);
      box.removeEventListener("click", bodyClick);
    };
  }, [html, made, body.status]);
  // 画像のために読み直したが読めなかったら、読み込めていない画像と動画を字に戻す
  const { retrying } = body;
  useEffect(() => {
    if (failedAt === null || !retrying || !el.current) return;
    for (const m of el.current.querySelectorAll("img, video")) if (mediaBroken(m)) mediaFailed(m);
  }, [failedAt, retrying]);

  if (body.status === "loading")
    return (
      <div className={`${styles.body} ${styles.load}`} role="status" id={id} data-testid="issue-body" data-state="loading">
        <Spin />
        本文を読んでいます
      </div>
    );
  if (body.status === "failed")
    return (
      <div className={`${styles.body} ${styles.fail}`} role="status" id={id} data-testid="issue-body" data-state="failed">
        <p>本文を読めませんでした。</p>
      </div>
    );
  if (!html)
    return (
      <div className={styles.body} id={id} data-testid="issue-body" data-state="ok">
        <p className={styles.none}>本文はありません</p>
      </div>
    );
  return (
    <div
      key={made}
      ref={el}
      className={`${styles.body} ${styles.md}`}
      id={id}
      data-testid="issue-body"
      data-state="ok"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

/**
 * PR の本文。画面の高さの 1/3 で切り、超えるときだけ「続きを表示」で開け閉めする。open と onOpen は開いているかとその切り替え（PR を替えたら閉じるのは使う側）。
 * 超えているかは、枠と中身の大きさが変わるたびに測り、枠の data-clip に書く。開いている間は測らない。
 */
export function ClippedBody({ body, open, onOpen }: { body: Body; open: boolean; onOpen: (open: boolean) => void }) {
  const box = useRef<HTMLDivElement | null>(null);
  const [clip, setClip] = useState(false);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || open) return;
    const measure = () => setClip(el.scrollHeight > el.clientHeight + 1);
    const sizes = new ResizeObserver(measure);
    sizes.observe(el);
    if (el.firstElementChild) sizes.observe(el.firstElementChild);
    measure();
    return () => sizes.disconnect();
  }, [open, body.status, body.data?.html]);
  /** 本文を開く。閉じた枠の中がずれていたら、その分を列のスクロールに移す（見えていた所を動かさない）。 */
  const openBody = () => {
    const el = box.current;
    if (!el) return;
    const top = el.scrollTop;
    el.scrollTop = 0;
    onOpen(true);
    if (top) requestAnimationFrame(() => { const pane = el.closest<HTMLElement>("[data-scroll]"); if (pane) pane.scrollTop += top; });
  };
  return (
    <>
      <div
        ref={box}
        className={styles.clip}
        id="repoPullBody"
        data-testid="pull-body"
        data-clip={clip || undefined}
        data-open={open || undefined}
        onScroll={(e) => { if (e.currentTarget.scrollTop && !open) openBody(); }}
        onFocus={(e) => {
          if (open) return;
          const el = e.currentTarget;
          if (el.scrollTop || e.target.getBoundingClientRect().bottom > el.getBoundingClientRect().bottom) openBody();
        }}
      >
        <div>
          <BodyMarkdown body={body} />
        </div>
      </div>
      <Button className={styles.more} aria-expanded={open} aria-controls="repoPullBody" data-testid="pull-more" onPress={() => onOpen(!open)}>
        {open ? "折りたたむ" : "続きを表示"}
        <ChevronIcon />
      </Button>
    </>
  );
}
