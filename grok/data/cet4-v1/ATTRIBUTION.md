# 四级综合词库来源与许可

这是聚光单词的**四级综合学习词库**，不是全国大学英语四、六级考试委员会（NEEA）
官方发布的完整考试词表。所有覆盖数字都以本目录 `headwords.json` 中冻结的清单为
分母，不等于词族数、真实考试覆盖率、个人词汇量或 CET-4 考试分数。

## 组合构成（v1）

1. **四级·高频启动**：优先编排聚光既有 `tracks.js` 中的四级基础起步词头。
2. **四级·大学学术核心**：[NAWL 1.2](https://www.newgeneralservicelist.com/new-academic-word-list)（Browne, Culligan and Phillips；957 个学术词头，CC BY-SA 4.0）中超出高考词库的核心学术词。
3. **四级·通用高频拓展**：[NGSL 1.2 及补充词头](https://www.newgeneralservicelist.com/new-general-service-list)（Browne, Culligan and Phillips；2,809 主表 + 52 补充，CC BY-SA 4.0）中超出高考词库的通用高频词。
4. **四级·基础巩固**：复用聚光既有高考双语词库的其余核心单词（含对应中考基础词）。
5. **四级·固定搭配**：复用既有高考固定搭配，并按单词卡片的 `related` 字段补齐本地词库中对应的核心搭配词条，支持闯关中的搭配门控与跨组查阅。

## 双语词条与许可说明

- NGSL 1.2 / NAWL 1.2 参考清单为 [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)；
  本目录 `headwords.json` 与基于其生成的词库数据按 CC BY-SA 4.0 提供，不改变应用代码、音效或其他词库的许可。
- 来自聚光雅思池的 Word Atlas 双语词条与搭配保留原始 `source` 与 `source_id` 标记，
  版权归 Word Atlas contributors 所有（[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)，
  上游：`https://github.com/designfuchen/word-atlas`），内容经过筛选、去重、分组与教学化链接整理。
  上游部分例句由 AI 生成并经自动校验，未逐条人工审校。
- 复用聚光既有中考、高考、原版核心与旧版四级基础词条时，保留各自 `source` 标记。
- 部分词典音标来自 [ECDICT](https://github.com/skywind3000/ECDICT)（MIT 许可，见 `ECDICT-LICENSE.txt`）。
- 未声明任何考试机构或上游词表作者为本产品背书。

## 后续替换与进度键说明

- 如有独立授权的标准 CET-4 大纲词表，可通过仓库 `tools/build_cet4_bank.py --headwords <词表文件>` 重新生成。
- 正式面向学生开放后，分组顺序应保持冻结；新增词条须向后追加，避免重排旧单元导致学习进度键错位。
- 四级使用独立词库前缀 `cet4|`，不改动也不继承既有的中考、高考、雅思学习记录。
