export interface FormsConfig {
  /** Where a contact form message goes: info@. */
  to: string;
  /** The website's addresses a form may come from, such as `https://cyccommunitysailing.org`. */
  allowedOrigins: string[];
  /** Where to send the visitor back to when the form's own address isn't one of them. */
  siteUrl: string;
  /** How many messages one IP may send an hour. */
  perIp: number;
}

export interface Fields {
  first_name: string;
  last_name: string;
  email: string;
  phone: string;
  message: string;
}

export interface Message {
  to: string;
  replyTo: { name: string; address: string };
  subject: string;
  text: string;
}

export type Checked = { outcome: "drop" } | { outcome: "refuse"; reason: string } | { outcome: "send"; fields: Fields };

/** Allows `limit` calls per key in any `windowMs`. */
export function limiter(limit: number, windowMs: number): (key: string, now?: number) => boolean;
/** ALTCHA's puzzle, for the visitor's browser to solve. */
export interface Puzzle {
  algorithm: "SHA-256";
  challenge: string;
  maxNumber: number;
  salt: string;
  signature: string;
}
/** Makes puzzles, and checks a form's answer to one. Each answer works once, for 5 minutes. */
export function puzzles(): { create(now?: number): Puzzle; solved(answer: unknown, now?: number): boolean };
/** What to do with a submitted form. */
export function check(form: Record<string, unknown>, origin: string, allowedOrigins: string[]): Checked;
/** The email info@ gets. */
export function compose(fields: Fields, to: string): Message;

interface Request {
  body?: unknown;
  ip?: string;
  get(header: string): string | undefined;
  [Symbol.asyncIterator](): AsyncIterator<string>;
}
interface Response {
  redirect(status: number, url: string): void;
  set(header: string, value: string): void;
  json(body: unknown): void;
}
/** The router for `config`. `send` sends one email. */
export function routes(
  router: {
    get(path: string, handler: (req: Request, res: Response) => void): void;
    post(path: string, handler: (req: Request, res: Response) => Promise<void>): void;
  },
  config: FormsConfig,
  send: (message: Message) => Promise<void>,
  logger: { error(error: unknown, message: string): void; warn(message: string): void },
): void;
