import { registerPage } from '../../reader/history.js';
import { readPageShellLayout } from '../../layout.js';

export type InfoType = 'guide' | 'privacy' | 'help' | 'about';

interface InfoSection {
  readonly heading: string;
  readonly body: string;
}

interface InfoContent {
  readonly title: string;
  readonly hero: string;
  readonly subtitle: string;
  readonly sections: readonly InfoSection[];
  readonly finalHeading: string;
  readonly finalBody: string;
}

export const INFO_CONTENT: Readonly<Record<InfoType, InfoContent>> = {
  guide: {
    title: '如何用小微记日记',
    hero: '说给小微听',
    subtitle: '在微信里打开小微，试着这样说。',
    sections: [
      {
        heading: '随手记一件事',
        body: '小微，把这件事记到说一句日记里：\n今天带女儿去湖边捡了松果。',
      },
      {
        heading: '补记过去的事',
        body: '小微，帮我在说一句日记里补上昨天的事：\n晚上和老朋友一起吃了饭。',
      },
    ],
    finalHeading: '在哪里查看？',
    finalBody: '等小微提示保存成功后，回到「今天」阅读。\n补记的内容可以在「回忆」里按日期查找。',
  },
  privacy: {
    title: '隐私与数据',
    hero: '你的日记，只属于你',
    subtitle: '关于日记如何被使用与保护。',
    sections: [
      {
        heading: '只读展示',
        body: '日记与附件只用于在「今天」和「回忆」\n中展示。',
      },
      {
        heading: '写入由你发起',
        body: '只有你明确要求记录时，小微才会写入新的记录；\n小程序内不提供编辑入口。',
      },
    ],
    finalHeading: '删除与导出',
    finalBody: '当前版本暂不支持删除或导出日记；\n后续如开放会在此说明。',
  },
  help: {
    title: '帮助与反馈',
    hero: '遇到问题？',
    subtitle: '先看看这些常见问题。',
    sections: [
      {
        heading: '怎么记一条日记？',
        body: '在微信里对小微说：\n把这件事记到说一句日记里。',
      },
      {
        heading: '怎样补记以前的事？',
        body: '对小微说清楚日期和事情，\n保存后会在「回忆」里按日期出现。',
      },
    ],
    finalHeading: '还有其他问题？',
    finalBody: '当前版本暂未开放反馈入口；\n可以先查看使用指南，了解记录方式。',
  },
  about: {
    title: '关于说一句日记',
    hero: '说一句日记',
    subtitle: 'Say a Line · 把日常留给未来。',
    sections: [
      {
        heading: '它是怎么记的',
        body: '由小微在微信对话里记录，\n再回到这里安静地读。',
      },
      {
        heading: '当前版本',
        body: '版本 0.1.0',
      },
    ],
    finalHeading: '写给谁',
    finalBody: '写给愿意把小事留下来的你。',
  },
};

function resolveInfoType(value: string | undefined): InfoType {
  return value === 'privacy' || value === 'help' || value === 'about' || value === 'guide'
    ? value
    : 'guide';
}

export const page = registerPage({
  data: {
    height: 0,
    ...INFO_CONTENT.guide,
    sections: INFO_CONTENT.guide.sections,
  },
  onLoad(options: { readonly type?: string }) {
    const content = INFO_CONTENT[resolveInfoType(options.type)];
    this.setData({
      height: readPageShellLayout().contentHeight,
      ...content,
      sections: content.sections,
    });
  },
});
