import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { MemoryLedgerStore } from "./ledger.js";
import type { JobLedgerSnapshot } from "./types.js";

export class FileLedgerStore extends MemoryLedgerStore {
  private readonly filePath: string;

  constructor(filePath: string, existingSnapshot?: JobLedgerSnapshot) {
    super(existingSnapshot);
    this.filePath = filePath;
  }

  static async loadOrCreate(filePath: string): Promise<FileLedgerStore> {
    try {
      const raw = await readFile(filePath, "utf8");
      const parsed = JSON.parse(raw) as JobLedgerSnapshot;
      return new FileLedgerStore(filePath, parsed);
    } catch {
      return new FileLedgerStore(filePath);
    }
  }

  protected override async persist(): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.tmp`;
    await writeFile(tmpPath, JSON.stringify(this.snapshot, null, 2), "utf8");
    await rename(tmpPath, this.filePath);
  }
}
