import { describe, expect, it } from 'vitest';
import { parseOutlineText } from '../../src/utils/outline-parser';

const SAMPLE_COMPLEX_OUTLINE = `
### 全系列9卷（三部曲）主线、情感、掉马与事业弧光规划

全系列规划为**本编9卷（每卷40话、11.2万字，累计360话约100.8万字）＋1–2卷实体短篇外传集（DLC）**。首作《午前二時の彼女》围绕废部危机与双层马甲展开。

| **卷次与分部** | **Web对应话数与字数** | **事业与商业升级弧光** | **错位、掉马与公关危机主轴** | **情感弧光与焦点女主** |
| --- | --- | --- | --- | --- |
| **第1卷**（第一部·起）<br>夏日展会反杀篇 | 1–40话<br>（11.2万字） | 挽救废部→四人秘密建队→出展夏回 | 20话掉马①：澪＝黒乃暴露；38话掉马②：琥珀＝NULL_0x | 焦点：澪＆琥珀收服＋琉奈铺垫 |
| **第2卷**（第一部·承转）<br>十万同接＆文化祭篇 | 41–80话<br>（11.2万字） | LUNA十万同接大型联动实况 | 58话掉马③：琉奈＝LUNA暴露；78话反向掉马④ | 焦点：月城琉奈主场爆发 |
| **第3卷**（第一部·合）<br>完全版封神获奖篇 | 81–120话<br>（11.2万字） | 打磨《午前二時の彼女》完全版夺冠 | 隐私曝光战反击 | 正宫确立 |
| **第4卷**（第二部·起）<br>联机鬼畜新作 | 121–160话<br>（11.2万字） | Studio 2AM成立 | 地下恋爱修罗场 | 秘密恋人高糖日常 |
| **第5卷**（第二部·承）<br>京都国际大展 | 161–200话<br>（11.2万字） | 南下京都国际独立展 | 原画图层直播鉴真 | 黑木澪独立个人回 |
| **第6卷**（第二部·转）<br>百万订阅3D披露 | 201–240话<br>（11.2万字） | 销量破30万 | 开源引擎专利保卫战 | 椎名琥珀高光回 |
| **第7卷**（第三部·起）<br>毕业进路分歧 | 241–280话<br>（11.2万字） | 高三秋冬进路选择 | 制作人自我怀疑 | 反向治愈 |
| **第8卷**（第三部·转）<br>第四面墙崩塌 | 281–320话<br>（11.2万字） | 元叙事ARG交互 | 恶意剧透与DDoS防御 | 全员群像爆发 |
| **第9卷**（第三部·终）<br>世界级封神与纯爱终章 | 321–360话<br>（11.2万字） | 横扫大赏与动画化 | 马甲体面谢幕 | 悠真×琉奈纯爱大团圆 |
| **外传短篇集（DLC）** | 商业实体加笔 | 收录名帖红字版 | 补全隐藏伏笔 | 粉丝福利 |

### 5.1 首卷定量配比与网感防雷预算
* 单话控制在 **2,600–3,000字（均话2,800字）**，首卷总计 **112,000字**。
* 网感文本严控在 13.6% 预算之内，防止字数注水差评。

### 5.2 第1卷全40话逐话详细大纲

#### 第一幕：废部危机与四人开发班成型

| **话数** | **建议章节标题** | **预计字数** | **核心剧情与游戏开发推进** | **留存钩子** |
| --- | --- | --- | --- | --- |
| **第1话** | 最恐ホラーの怨霊にプロポーズした日 | 3,000字 | 悠真以YUM4之名发帖爆火，次日部活面临废部。 | 同桌琉奈笔记本掉出YUM4剪报 |
| **第2话** | 隣の席の優等生と、深夜二時の推しVTuber | 2,800字 | 悠真收看LUNA直播给出神提示。 | 琉奈在广播室拦住悠真 |

#### 第二幕：中盘掉马

| **话数** | **建议章节标题** | **预计字数** | **核心剧情与游戏开发推进** | **留存钩子** |
| --- | --- | --- | --- | --- |
| **第20话** | 【第一段掉马】私が『黒乃』よ | 2,900字 | 黑木澪推开后台面板自曝身份并发布认证新绘。 | 商业大厂空降同展宣战 |
`;

describe('parseOutlineText 多格式大纲预解析', () => {
  it('能无损解析多部曲卷纲表、过滤外传行、合并多幕逐话表并嗅探全局规格', () => {
    const parsed = parseOutlineText(SAMPLE_COMPLEX_OUTLINE);

    expect(parsed.detectedMode).toBe('web');
    expect(parsed.detectedLang).toBe('zh');
    expect(parsed.suggestedTitle).toBe('午前二時の彼女');
    expect(parsed.detectedTotalWords).toBe(1008000);
    expect(parsed.detectedChapterWords).toBe(2800);
    expect(parsed.formatHints).toContain('Markdown 卷纲表');
    expect(parsed.formatHints).toContain('Markdown 逐话/章明细表');

    // 9 个正篇卷，外传 DLC 不混入正篇卷号
    expect(parsed.volumes).toHaveLength(9);
    expect(parsed.volumes[0]).toMatchObject({
      number: 1,
      targetChapterCount: 40,
      chapterRange: [1, 40],
    });
    expect(parsed.volumes[0].title).toContain('夏日展会反杀篇');
    expect(parsed.volumes[0].outline).toContain('【事业与商业升级弧光】');
    expect(parsed.volumes[8].number).toBe(9);

    // 外传与排期预算被收进 planningNotes
    expect(parsed.planningNotes.some(note => note.includes('DLC') || note.includes('外传'))).toBe(true);
    expect(parsed.planningNotes.some(note => note.includes('13.6%'))).toBe(true);

    // 跨分幕表格的话数全部归属第1卷并保留原字数与结构化摘要
    expect(parsed.chapters).toHaveLength(3);
    expect(parsed.chapters.map(c => c.number)).toEqual([1, 2, 20]);
    expect(parsed.chapters[0]).toMatchObject({
      number: 1,
      volumeNumber: 1,
      title: '最恐ホラーの怨霊にプロポーズした日',
      targetWords: 3000,
    });
    expect(parsed.chapters[0].summary).toContain('【留存钩子】同桌琉奈笔记本掉出YUM4剪报');
    expect(parsed.chapters[2].volumeNumber).toBe(1);
  });

  it('支持非表格的标题与列表大纲及文库版规格识别', () => {
    const text = `
# 《星海炼金工房》
总字数约 12 万字，文库版每章约 6000 字。

## 第1卷 灰烬港的来信
少女在废弃码头捡到会说话的怀表。

- 第1章 雾夜港口：主角艾尔接到匿名委托前往旧港区。
- 第2章 齿轮契约：在地下钟楼触发古代机关。
`;
    const parsed = parseOutlineText(text);

    expect(parsed.suggestedTitle).toBe('星海炼金工房');
    expect(parsed.detectedMode).toBe('bunko');
    expect(parsed.detectedTotalWords).toBe(120000);
    expect(parsed.detectedChapterWords).toBe(6000);
    expect(parsed.volumes).toHaveLength(1);
    expect(parsed.volumes[0]).toMatchObject({ number: 1, title: '灰烬港的来信' });
    expect(parsed.chapters).toHaveLength(2);
    expect(parsed.chapters[0]).toMatchObject({
      number: 1,
      volumeNumber: 1,
      title: '雾夜港口',
      summary: '主角艾尔接到匿名委托前往旧港区。',
    });
  });
});
