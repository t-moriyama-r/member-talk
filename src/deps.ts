import type { Context } from 'hono';
import type { Config } from './config.ts';
import type { Keys } from './crypto.ts';

export interface FileStore {
  /** ttlSec を付けると、消し忘れても保管場所の側で自動的に消える */
  put(key: string, bytes: Uint8Array<ArrayBuffer>, ttlSec?: number): Promise<void>;
  get(key: string): Promise<Uint8Array<ArrayBuffer> | null>;
  delete(keys: string[]): Promise<void>;
}
export interface Mail { to: string; subject: string; text: string }
export interface Mailer { send(mail: Mail): Promise<void> }

/** ログイン状態の持ち方。本番はCookie。 */
export interface SessionTransport {
  read(c: Context): string | undefined;
  write(c: Context, token: string, maxAgeSec: number): void;
  clear(c: Context): void;
  /** 前にログインした端末の印。だれの端末かは、印からは読めない */
  remember?(c: Context, mark: string | null): void;
  known?(c: Context): string | undefined;
}

/** 決済の差し替え口。今は銀行振込だけ。カードを足すときは start で決済ページのURLを返す。 */
export interface PaymentProvider {
  id: string;
  /** manual: 入金を管理画面で確かめる / redirect: 決済会社のページへ送る */
  start(p: { paymentId: string; memberNo: string; amount: number }): Promise<{ kind: 'manual' } | { kind: 'redirect'; url: string }>;
}

export interface Deps {
  db: D1Database;
  files: FileStore;
  mailer: Mailer;
  keys: Keys;
  config: Config;
  session: SessionTransport;
  payment: PaymentProvider;
  /** 管理者なら記録に残す名前、違えば null */
  admin(c: Context): Promise<string | null>;
  now(): number;
  /** 応答を返したあとに続ける仕事。無ければ、その場で終わるまで待つ */
  later?(work: Promise<unknown>): void;
  /** ログイン画面を操作しているのが人かを確かめる。公開版では必ず入る。手元と試作版では省く */
  human?(token: string, ip: string | undefined, host: string): Promise<boolean>;
  /** 運営への知らせを送るアドレス */
  owner?: string;
  /** 公開前に足りないもの。管理画面に出す */
  missing?: string[];
  /** 会員以外にも開いているか。準備中は運営者だけが入れる */
  open?: boolean;
  /** 使用量の段階。1 なら新しい登録と写真を止める */
  level: 0 | 1 | 2;
  /** 画像の置き場所の段階。1 なら新しい写真、2 なら書類の受け付けも止める */
  fileLevel?: 0 | 1 | 2;
  /** 会員ごとの1日の上限。手元と試作版では省く */
  quota?: { over(userId: string): Promise<boolean>; done(userId: string): Promise<void> };
}

export interface User {
  id: string; member_no: string; email_hash: string; email_enc: string;
  gender: 'f' | 'm' | null; birth_year: number | null;
  status: 'active' | 'suspended' | 'left'; suspended_at: number | null; money_op: string; age_status: 'none' | 'pending' | 'approved' | 'rejected';
  queued_at: number | null; admitted_at: number | null; paid_until: number | null; privacy_at: number | null; talk_ok: string | null; pace_ok: number | null; pace_at: number | null;
  hidden: number; notify: number; seen_day: string | null; likes_seen_at: number; created_at: number;
  nickname: string | null; wish: string | null; // profiles から
}
export type Vars = { deps: Deps; user: User; admin: string };
export type AppEnv = { Variables: Vars };
export type C = Context<AppEnv>;

export const bankTransfer: PaymentProvider = { id: 'bank', start: async () => ({ kind: 'manual' }) };
