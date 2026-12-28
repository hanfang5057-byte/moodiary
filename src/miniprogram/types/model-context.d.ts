declare namespace WechatMiniprogram {
  interface ModelContextSkill {
    registerAPI(name: string, handler: (...args: never[]) => unknown): void;
  }

  interface Wx {
    readonly modelContext: {
      createSkill(path: string): ModelContextSkill;
    };
  }
}
