/**
 * ブラウザの通知（Web Push）。コンソールの「通知の設定」のシートで登録した購読を `den.db` の表 `push_subscriptions` に持ち、
 * 人格が質問・承認・連絡を登録したら（`ask_question`）と、den がアカウントの通知（Claude のサインインの期限）を登録したら、その種類をオンにしている購読に送る。
 * 種類のオン・オフは購読（ブラウザ）ごと。送るのは npm の `web-push` で、VAPID の鍵は初めに作って表 `push_keys` に残す（作り直すと、今の購読はすべて送れなくなる）。
 * 押し先のサービスが「もうない」（404・410）と答えた購読は外し、外したことを記録に残す。
 * ブラウザが購読を替えたら、service worker が新しい購読を前と同じ種類で登録し直し、前の購読を外す（src/web/site-page.ts）。
 */
import type { Database } from "bun:sqlite";
import webpush from "web-push";
import { DenError } from "./errors.ts";
import { QUESTION_KINDS, type QuestionKind } from "./questions.ts";
import { clipChars, oneLine } from "../transcript/web.ts";

const KEYS_SCHEMA = `CREATE TABLE IF NOT EXISTS push_keys (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  public_key TEXT NOT NULL,
  private_key TEXT NOT NULL,
  created_at INTEGER NOT NULL
)`;

const SUBSCRIPTIONS_SCHEMA = `CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  kinds TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
)`;

/** 購読の宛先の URL の長さの上限（字）。 */
const ENDPOINT_MAX = 2000;
/** 購読の鍵（base64url）の長さの上限（字）。 */
const KEY_MAX = 200;
/** 購読の数の上限。超えたら、一番古く替えたものから外す。 */
export const SUBSCRIPTIONS_MAX = 50;
/** 通知の文の長さの上限（字）。超えたら切って「…」を付ける。 */
export const PUSH_BODY_MAX = 200;
/** 通知を押したときに開くページ。コンソールのホームを開いて「通知」の画面を重ねる（console/notify.ts）。 */
export const INBOX_URL = "/?inbox";
/** アカウントの通知を押したときに開くページ。コンソールのホームに、プロファイル（`~/.claude-xxx`）の「サインイン」の画面を重ねる（console/SigninView.tsx）。 */
export const signinUrl = (profile: string): string => `/?signin=${encodeURIComponent(profile)}`;
/** 押し先のサービスが届けられないときに持っておく時間（秒）。 */
const TTL_SECONDS = 24 * 3600;

/** ブラウザの購読（`PushSubscription.toJSON()` の形）。 */
export type PushSubscriptionJson = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
};
/** VAPID の鍵と、送り手（`mailto:` か `https:` の URL）。 */
export type Vapid = { subject: string; publicKey: string; privateKey: string };
/** 1 件を送る。失敗は投げる（押し先のサービスのステータスコードを `statusCode` に持つ）。 */
export type PushSend = (
  subscription: PushSubscriptionJson,
  payload: string,
  vapid: Vapid,
) => Promise<void>;
/**
 * 通知の中身。サービスワーカーが読む（src/web/site-page.ts）。`tag` は質問の番号（`#q12`）。
 * `waiting` は送るときに答えを待つ質問・承認・連絡の番号。サービスワーカーは、`tag` の番号までのうちこれにない質問の通知を閉じる。
 */
export type PushMessage = {
  title: string;
  body: string;
  url: string;
  tag: string;
  waiting?: number[];
};
/**
 * 通知に載せる答えを待つ番号の数の上限。Web Push の中身は 4KB ほどまでなので、超えたら載せない（サービスワーカーは通知を閉じない）。
 */
export const PUSH_WAITING_MAX = 200;

/** web-push で送る。 */
const webPushSend: PushSend = async (subscription, payload, vapid) => {
  await webpush.sendNotification(subscription, payload, {
    vapidDetails: vapid,
    TTL: TTL_SECONDS,
  });
};

export type PushOptions = {
  /** 1 件を送る。省くと web-push で送る。 */
  send?: PushSend;
  /** VAPID の送り手。コンソールの URL のオリジンが分かればそれ。省くか、null か `https:` でなければ `mailto:` の仮のもの。 */
  subject?: () => string | null;
  now?: () => number;
};

/** 送り手が分からないときの VAPID の送り手。 */
const FALLBACK_SUBJECT = "mailto:den@localhost.invalid";

type Row = {
  endpoint: string;
  p256dh: string;
  auth: string;
  kinds: string;
  created_at: number;
  updated_at: number;
};

export class Pushes {
  private readonly send: PushSend;
  private readonly now: () => number;
  private readonly keys: { publicKey: string; privateKey: string };

  constructor(
    private readonly db: Database,
    private readonly options: PushOptions = {},
  ) {
    this.send = options.send ?? webPushSend;
    this.now = options.now ?? Date.now;
    this.db.exec(KEYS_SCHEMA);
    this.db.exec(SUBSCRIPTIONS_SCHEMA);
    this.keys = this.loadKeys();
  }

  /** VAPID の公開鍵（base64url）。ブラウザが購読するときに使う。 */
  get publicKey(): string {
    return this.keys.publicKey;
  }

  /** 購読の宛先の、オンにしている種類。登録していなければ null。 */
  kindsOf(endpoint: unknown): QuestionKind[] | null {
    if (endpoint === undefined || endpoint === null) return null;
    const row = this.db
      .query("SELECT * FROM push_subscriptions WHERE endpoint = $endpoint")
      .get({ endpoint: endpointArg(endpoint) }) as Row | null;
    return row === null ? null : parseKinds(row.kinds);
  }

  /** 購読を登録するか、オンにする種類を置き換える。オンにした種類を返す。上限を超えたら、一番古く替えた購読から外す。 */
  save(subscription: unknown, kinds: unknown): QuestionKind[] {
    const sub = subscriptionArg(subscription);
    const list = kindsArg(kinds);
    const at = this.now();
    this.db.transaction(() => {
      this.db
        .query(
          `INSERT INTO push_subscriptions (endpoint, p256dh, auth, kinds, created_at, updated_at) VALUES ($endpoint, $p256dh, $auth, $kinds, $at, $at)
           ON CONFLICT (endpoint) DO UPDATE SET p256dh = $p256dh, auth = $auth, kinds = $kinds, updated_at = $at`,
        )
        .run({
          endpoint: sub.endpoint,
          p256dh: sub.keys.p256dh,
          auth: sub.keys.auth,
          kinds: JSON.stringify(list),
          at,
        });
      this.db
        .query(
          "DELETE FROM push_subscriptions WHERE endpoint NOT IN (SELECT endpoint FROM push_subscriptions ORDER BY updated_at DESC, created_at DESC LIMIT $max)",
        )
        .run({ max: SUBSCRIPTIONS_MAX });
    })();
    return list;
  }

  /** 購読を外す。外したら true。 */
  remove(endpoint: unknown): boolean {
    return (
      this.db
        .query("DELETE FROM push_subscriptions WHERE endpoint = $endpoint")
        .run({ endpoint: endpointArg(endpoint) }).changes > 0
    );
  }

  /**
   * 種類 `kind` をオンにしている購読に送り、送れた数を返す。押し先のサービスが「もうない」（404・410）と答えた購読は外す。
   * ほかの失敗は記録して、次からも送る。
   */
  async notify(kind: QuestionKind, message: PushMessage): Promise<number> {
    const rows = (
      this.db.query("SELECT * FROM push_subscriptions").all() as Row[]
    ).filter((row) => parseKinds(row.kinds).includes(kind));
    if (rows.length === 0) return 0;
    const { waiting, ...rest } = message;
    const payload = JSON.stringify({
      ...rest,
      body: clipChars(oneLine(message.body), PUSH_BODY_MAX),
      ...(waiting && waiting.length <= PUSH_WAITING_MAX ? { waiting } : {}),
    });
    // web-push は https: か mailto: でない送り手を断るので、ほかは仮のものにする
    const origin = this.options.subject?.() ?? null;
    const vapid: Vapid = {
      subject: origin?.startsWith("https:") ? origin : FALLBACK_SUBJECT,
      ...this.keys,
    };
    const results = await Promise.allSettled(
      rows.map((row) =>
        this.send(
          {
            endpoint: row.endpoint,
            keys: { p256dh: row.p256dh, auth: row.auth },
          },
          payload,
          vapid,
        ),
      ),
    );
    let sent = 0;
    results.forEach((result, index) => {
      if (result.status === "fulfilled") {
        sent++;
        return;
      }
      const status = (result.reason as { statusCode?: unknown } | null)
        ?.statusCode;
      if (status === 404 || status === 410) {
        this.remove(rows[index]!.endpoint);
        // 通知が知らないうちに止まらないよう、外したことを残す
        console.log(
          `push: 購読を外しました（${status}、${hostOf(rows[index]!.endpoint)}）`,
        );
      } else
        console.error(
          `push: 通知を送れません（${hostOf(rows[index]!.endpoint)}）:`,
          status ?? result.reason,
        );
    });
    return sent;
  }

  /** VAPID の鍵。まだなければ作って残す。 */
  private loadKeys(): { publicKey: string; privateKey: string } {
    const row = this.db
      .query("SELECT public_key, private_key FROM push_keys WHERE id = 1")
      .get() as { public_key: string; private_key: string } | null;
    if (row !== null)
      return { publicKey: row.public_key, privateKey: row.private_key };
    const made = webpush.generateVAPIDKeys();
    // 同じ den.db を開いたほかの den が先に作っていれば、そちらを使う
    this.db
      .query(
        "INSERT OR IGNORE INTO push_keys (id, public_key, private_key, created_at) VALUES (1, $public, $private, $at)",
      )
      .run({
        public: made.publicKey,
        private: made.privateKey,
        at: this.now(),
      });
    const saved = this.db
      .query("SELECT public_key, private_key FROM push_keys WHERE id = 1")
      .get() as { public_key: string; private_key: string };
    return { publicKey: saved.public_key, privateKey: saved.private_key };
  }
}

/** 購読の宛先。`https:` の URL。 */
function endpointArg(value: unknown): string {
  if (typeof value !== "string" || value.length > ENDPOINT_MAX)
    throw new DenError("invalid", "endpoint は https の URL です");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new DenError("invalid", "endpoint は https の URL です");
  }
  if (url.protocol !== "https:" || url.username || url.password)
    throw new DenError("invalid", "endpoint は https の URL です");
  return value;
}

/** 購読（`{endpoint, keys: {p256dh, auth}}`）。 */
function subscriptionArg(value: unknown): PushSubscriptionJson {
  if (typeof value !== "object" || value === null)
    throw new DenError(
      "invalid",
      "subscription は {endpoint, keys: {p256dh, auth}} です",
    );
  const { endpoint, keys } = value as { endpoint?: unknown; keys?: unknown };
  const { p256dh, auth } = (
    typeof keys === "object" && keys !== null ? keys : {}
  ) as { p256dh?: unknown; auth?: unknown };
  const key = (v: unknown, name: string): string => {
    if (
      typeof v !== "string" ||
      v.length === 0 ||
      v.length > KEY_MAX ||
      !/^[A-Za-z0-9_-]+=*$/.test(v)
    )
      throw new DenError("invalid", `keys.${name} は base64url の文字列です`);
    return v;
  };
  return {
    endpoint: endpointArg(endpoint),
    keys: { p256dh: key(p256dh, "p256dh"), auth: key(auth, "auth") },
  };
}

/** オンにする種類の並び。重ねず、`QUESTION_KINDS` の順にそろえる。 */
function kindsArg(value: unknown): QuestionKind[] {
  if (
    !Array.isArray(value) ||
    !value.every((kind) =>
      (QUESTION_KINDS as readonly unknown[]).includes(kind),
    )
  ) {
    throw new DenError(
      "invalid",
      `kinds は ${QUESTION_KINDS.join("・")} の配列です`,
    );
  }
  return QUESTION_KINDS.filter((kind) => value.includes(kind));
}

function parseKinds(text: string): QuestionKind[] {
  try {
    const list = JSON.parse(text) as unknown;
    return Array.isArray(list)
      ? QUESTION_KINDS.filter((kind) => list.includes(kind))
      : [];
  } catch {
    return [];
  }
}

/** 記録に出す、購読の宛先のホスト（宛先の URL は秘密を含むので、全体は出さない）。 */
function hostOf(endpoint: string): string {
  try {
    return new URL(endpoint).host;
  } catch {
    return "?";
  }
}
