import { isExpiring } from "./jwt";

export class UploadAuth {
  private token: string | undefined;
  private pending: Promise<string> | undefined;

  constructor(private readonly load: () => Promise<string>) {}

  async get(): Promise<string> {
    if (this.token && !isExpiring(this.token)) return this.token;
    return this.refresh();
  }

  refresh(): Promise<string> {
    this.pending ??= this.load()
      .then((token) => {
        this.token = token;
        return token;
      })
      .finally(() => {
        this.pending = undefined;
      });
    return this.pending;
  }

  async refreshIfStale(used: string | undefined): Promise<string> {
    if (this.token && this.token !== used) return this.token;
    return this.refresh();
  }
}
