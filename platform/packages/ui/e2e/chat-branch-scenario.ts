/**
 * 会話の分岐（質問のやり直し。#7236）を持つ合成の会話。3 製品の e2e の API の mock が共通で使う。
 *
 * `@playwright/test` は import しない（`layout-checks.ts` と同じ理由）。確かめる式は各製品の spec に書く。
 */
export interface BranchTurn {
  id: string;
  parentId: string | null;
  question: string;
}

export class MockChatBranches {
  readonly turns: BranchTurn[] = [];
  /** 最後に使った分岐の末端。 */
  leafId = "";

  constructor(questions: readonly string[]) {
    for (const question of questions) this.add(question, this.leafId || "root");
  }

  /** 質問を足し、その分岐を最後に使った分岐にする。`parent` は 1 つ前の往復（`root` は会話の最初）。 */
  add(question: string, parent: string): BranchTurn {
    const turn = { id: `q-${this.turns.length + 1}`, parentId: parent === "root" ? null : parent, question };
    this.turns.push(turn);
    this.leafId = turn.id;
    return turn;
  }

  private find(id: string | null) {
    return this.turns.find((turn) => turn.id === id);
  }

  private ancestors(id: string): BranchTurn[] {
    const path: BranchTurn[] = [];
    for (let turn = this.find(id); turn; turn = this.find(turn.parentId)) path.unshift(turn);
    return path;
  }

  /** `id` を通る分岐の往復（古い順）。末端は、その先で最後に足した往復。省略すると最後に使った分岐。 */
  path(id = this.leafId): BranchTurn[] {
    const last = [...this.turns].reverse().find((turn) => this.ancestors(turn.id).some((item) => item.id === id));
    return last ? this.ancestors(last.id) : [];
  }

  /** 最後に使った分岐にする。 */
  select(id: string) {
    this.leafId = this.path(id).at(-1)?.id ?? this.leafId;
  }

  /** 同じ所から分かれた、前と後の往復の ID。 */
  neighbours(id: string): [string | null, string | null] {
    const siblings = this.turns.filter((turn) => turn.parentId === this.find(id)?.parentId);
    const index = siblings.findIndex((turn) => turn.id === id);
    return [siblings[index - 1]?.id ?? null, siblings[index + 1]?.id ?? null];
  }
}
