// Google Sheets API with a service account (GOOGLE_SERVICE_ACCOUNT_JSON, docs/group-sheet.md).
// The sheet is shared with the service account's email as Editor. Only the cells Zamra fills are
// written: values (as if typed) and, for API-filled flight data, red text. The one exception is the
// view-only AKBAR SPLR FARES tab (lib/akbar-special-sheet.ts), which Zamra owns and replaces whole.
import { importPKCS8, SignJWT } from "jose";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets";
const SCOPE = "https://www.googleapis.com/auth/spreadsheets";

export interface ServiceAccount { client_email: string; private_key: string }

export function parseServiceAccount(json: string | undefined): ServiceAccount | null {
  if (!json) return null;
  try {
    const sa = JSON.parse(json) as Partial<ServiceAccount>;
    return sa.client_email && sa.private_key ? { client_email: sa.client_email, private_key: sa.private_key } : null;
  } catch {
    return null;
  }
}

/** Spreadsheet ID and tab (gid) from a Google Sheets link. */
export function sheetRef(link: string): { spreadsheetId: string; gid: number } | null {
  let url: URL;
  try { url = new URL(link.trim()); } catch { return null; }
  const m = url.pathname.match(/^\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})/);
  if (url.hostname !== "docs.google.com" || !m) return null;
  const gid = url.searchParams.get("gid") ?? url.hash.match(/gid=(\d+)/)?.[1] ?? "0";
  return { spreadsheetId: m[1], gid: Number(gid) };
}

/** A1 column letters for a 0-based index (0 → A, 26 → AA). */
export function columnLetter(i: number): string {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

export interface CellWrite { row: number; col: number; value: string; red?: boolean }   // 0-based row / column

export class SheetsClient {
  private token: string | null = null;
  // Workers' fetch must be called as a plain function (not as a method of this object: "Illegal invocation").
  private readonly send: (input: string, init?: RequestInit) => Promise<Response>;
  constructor(private sa: ServiceAccount, fetchImpl?: typeof fetch) {
    this.send = fetchImpl ? (input, init) => fetchImpl(input, init) : (input, init) => fetch(input, init);
  }

  private async accessToken() {
    if (this.token) return this.token;
    const key = await importPKCS8(this.sa.private_key, "RS256");
    const now = Math.floor(Date.now() / 1000);
    const assertion = await new SignJWT({ scope: SCOPE })
      .setProtectedHeader({ alg: "RS256", typ: "JWT" })
      .setIssuer(this.sa.client_email).setAudience(TOKEN_URL).setIssuedAt(now).setExpirationTime(now + 3600)
      .sign(key);
    const send = this.send;
    const res = await send(TOKEN_URL, {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
    });
    const d = await res.json().catch(() => ({})) as { access_token?: string; error_description?: string; error?: string };
    if (!res.ok || !d.access_token) throw new Error(`Google sign-in failed: ${d.error_description ?? d.error ?? `HTTP ${res.status}`}`);
    this.token = d.access_token;
    return this.token;
  }

  async call<T>(url: string, init: RequestInit = {}): Promise<T> {
    const send = this.send;
    const res = await send(url, { ...init, headers: { ...(init.headers ?? {}), Authorization: `Bearer ${await this.accessToken()}`, "Content-Type": "application/json" } });
    const d = await res.json().catch(() => ({})) as T & { error?: { message?: string; status?: string } };
    if (!res.ok) {
      const msg = d.error?.message ?? `HTTP ${res.status}`;
      if (res.status === 403 || res.status === 404) {
        throw new Error(`${msg}. Share the sheet with ${this.sa.client_email} as Editor.`);
      }
      throw new Error(msg);
    }
    return d;
  }

  /** The tab's title (ranges are addressed by title). */
  // Size of each tab (rows / columns): Google refuses writes outside it, so writes past the edge add room first.
  private grid = new Map<number, { rows: number; cols: number }>();

  async tabTitle(spreadsheetId: string, gid: number): Promise<string> {
    const d = await this.call<{ sheets?: { properties: { sheetId: number; title: string; gridProperties?: { rowCount?: number; columnCount?: number } } }[] }>(
      `${SHEETS}/${encodeURIComponent(spreadsheetId)}?fields=sheets.properties(sheetId,title,gridProperties(rowCount,columnCount))`);
    const tab = d.sheets?.find((s) => s.properties.sheetId === gid) ?? (gid === 0 ? d.sheets?.[0] : undefined);
    if (!tab) throw new Error(`The sheet has no tab with gid ${gid}. Copy the link while the right tab is open.`);
    const g = tab.properties.gridProperties;
    if (g?.rowCount && g.columnCount) this.grid.set(tab.properties.sheetId, { rows: g.rowCount, cols: g.columnCount });
    return tab.properties.title;
  }

  /** Adds columns / rows at the end of the tab when a write goes past its edge (e.g. the new "Zamra ID" column). */
  private async makeRoom(spreadsheetId: string, gid: number, cells: CellWrite[]) {
    const size = this.grid.get(gid);
    if (!size) return;
    const needCols = Math.max(...cells.map((c) => c.col)) + 1 - size.cols;
    const needRows = Math.max(...cells.map((c) => c.row)) + 1 - size.rows;
    const requests = [
      ...(needCols > 0 ? [{ appendDimension: { sheetId: gid, dimension: "COLUMNS", length: needCols } }] : []),
      ...(needRows > 0 ? [{ appendDimension: { sheetId: gid, dimension: "ROWS", length: needRows } }] : []),
    ];
    if (!requests.length) return;
    await this.call(`${SHEETS}/${encodeURIComponent(spreadsheetId)}:batchUpdate`, { method: "POST", body: JSON.stringify({ requests }) });
    this.grid.set(gid, { cols: size.cols + Math.max(needCols, 0), rows: size.rows + Math.max(needRows, 0) });
  }

  /** Every row of the tab as shown in the sheet (formatted text). */
  async readTab(spreadsheetId: string, title: string): Promise<string[][]> {
    const range = encodeURIComponent(`'${title.replace(/'/g, "''")}'`);
    const d = await this.call<{ values?: string[][] }>(`${SHEETS}/${encodeURIComponent(spreadsheetId)}/values/${range}?valueRenderOption=FORMATTED_VALUE&majorDimension=ROWS`);
    return d.values ?? [];
  }

  /** Replaces everything on the tab with these rows (as if typed): a header row in bold, frozen. Only for tabs Zamra owns. */
  async replaceTab(spreadsheetId: string, title: string, gid: number, rows: string[][]) {
    const cols = Math.max(1, ...rows.map((r) => r.length));
    const size = this.grid.get(gid);
    const needCols = size ? cols - size.cols : 0;
    const needRows = size ? rows.length + 1 - size.rows : 0;
    const tab = `'${title.replace(/'/g, "''")}'`;
    const base = `${SHEETS}/${encodeURIComponent(spreadsheetId)}`;
    await this.call(`${base}:batchUpdate`, {
      method: "POST",
      body: JSON.stringify({
        requests: [
          ...(needCols > 0 ? [{ appendDimension: { sheetId: gid, dimension: "COLUMNS", length: needCols } }] : []),
          ...(needRows > 0 ? [{ appendDimension: { sheetId: gid, dimension: "ROWS", length: needRows } }] : []),
          { updateSheetProperties: { properties: { sheetId: gid, gridProperties: { frozenRowCount: 1 } }, fields: "gridProperties.frozenRowCount" } },
          { repeatCell: { range: { sheetId: gid, startRowIndex: 0, endRowIndex: 1 }, cell: { userEnteredFormat: { textFormat: { bold: true } } }, fields: "userEnteredFormat.textFormat.bold" } },
        ],
      }),
    });
    if (size) this.grid.set(gid, { cols: size.cols + Math.max(needCols, 0), rows: size.rows + Math.max(needRows, 0) });
    await this.call(`${base}/values/${encodeURIComponent(tab)}:clear`, { method: "POST", body: "{}" });
    await this.call(`${base}/values/${encodeURIComponent(`${tab}!A1`)}?valueInputOption=USER_ENTERED`, {
      method: "PUT",
      body: JSON.stringify({ range: `${tab}!A1`, majorDimension: "ROWS", values: rows }),
    });
  }

  /** Writes cells as if typed (dates / times keep the sheet's formats), then colours the red ones. */
  async writeCells(spreadsheetId: string, title: string, gid: number, cells: CellWrite[]) {
    if (!cells.length) return;
    await this.makeRoom(spreadsheetId, gid, cells);
    const tab = `'${title.replace(/'/g, "''")}'`;
    await this.call(`${SHEETS}/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`, {
      method: "POST",
      body: JSON.stringify({
        valueInputOption: "USER_ENTERED",
        data: cells.map((c) => ({ range: `${tab}!${columnLetter(c.col)}${c.row + 1}`, values: [[c.value]] })),
      }),
    });
    const red = cells.filter((c) => c.red);
    if (!red.length) return;
    await this.call(`${SHEETS}/${encodeURIComponent(spreadsheetId)}:batchUpdate`, {
      method: "POST",
      body: JSON.stringify({
        requests: red.map((c) => ({
          repeatCell: {
            range: { sheetId: gid, startRowIndex: c.row, endRowIndex: c.row + 1, startColumnIndex: c.col, endColumnIndex: c.col + 1 },
            cell: { userEnteredFormat: { textFormat: { foregroundColor: { red: 0.85, green: 0, blue: 0 } } } },
            fields: "userEnteredFormat.textFormat.foregroundColor",
          },
        })),
      }),
    });
  }
}
