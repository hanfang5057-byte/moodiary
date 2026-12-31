import { probeAccount } from './apis/probeAccount.js';
import { probeImage } from './apis/probeImage.js';
import { probeRuntime } from './apis/probeRuntime.js';

const skill = wx.modelContext.createSkill('skills/validation');
skill.registerAPI('probeRuntime', probeRuntime);
skill.registerAPI('probeImage', probeImage);
skill.registerAPI('probeAccount', probeAccount);
