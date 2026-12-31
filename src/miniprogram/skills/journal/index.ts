import { appendEntry } from './apis/appendEntry.js';

const skill = wx.modelContext.createSkill('skills/journal');
skill.registerAPI('append_entry', appendEntry);
