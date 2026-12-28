import { z } from 'zod';
// 微信小程序运行时不保证允许 Function 构造器，关闭 Zod JIT 以使用运行时解析。
z.config({ jitless: true });
