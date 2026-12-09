# 场边比赛技术台

技术台从本地二进制文件接收场边记录。它依照赛程、名单和事件顺序复核换人、进球与判罚。确认结束的比赛参加小组积分，未结束的比赛只显示技术记录。所有示例均为合成；本项目不连接真实赛场、报名系统或比分平台。

## 启动

使用 Node.js 22.15 或较新 22.x，安装锁定依赖后执行 `npm test`，或者执行 `npm run build && npm run acceptance`。验收会生成本地比赛文件，演示坏包隔离、比赛归档、成绩复查以及查询换人。程序是离线命令行工具。

## 日常工作

- `npm start -- pack MATCH-JSON BUNDLE` 将编辑记录转换为比赛包，`inspect BUNDLE` 显示解析后的事件。
- `npm start -- archive SCHEDULE ARCHIVE [BUNDLE...]` 检查场地登记和全部来件后合并原始证据。完全相同的场边档案可重发，同一设备序号的不同内容或同一比赛的两份不同档案需人工处理。检查不通过时原输出不被替换。
- `npm start -- inventory ARCHIVE` 复核已归档比赛、来源大小和重复次数，并列出每个包的校验状态与坏段影响类别。
- `npm start -- quarantine ARCHIVE` 列出隔离的坏段：每条给出比赛、设备、出处摘要、字节偏移、序号和影响类别（`score` 进球与比分、`discipline` 纪律、`lineup` 在场状态、`review` 裁判复核、`remark` 仅附注显示），以及后续正确材料是否已补交（`repairedBy`）。
- `npm start -- review ARCHIVE REPORT` 产生可复算的 JSON，`check ARCHIVE REPORT` 核对历史报表与源材料，发现不同返回退出码 2。
- `npm start -- group ARCHIVE GROUP` 查询小组积分、比赛状态和比分来源。已完赛且比分证据完整才按胜三分、平一分、负零分排列，依次比较积分、净胜球、进球。相同数值按球队编号稳定展示。`qualify ARCHIVE GROUP SLOTS` 只在排定比赛均结束且无比分坏段时给出确定晋级人选，晋级边界同分时列出待决队。
- `npm start -- timeline ARCHIVE MATCH FIRST LAST` 按包含起止序号的范围回看，`score-at ARCHIVE MATCH SECOND` 查询某秒内行动结束后的比分。相同时钟秒按事件顺序记录。比分证据缺失时结果仍返回，但 `scoreConfirmed` 为假且不显示确定积分。
- `npm start -- players ARCHIVE MATCH` 查看换人和红黄牌影响下的个人在场时间，输出同时携带 `scoreConfirmed`、`disciplineConfirmed`、`remarkOnlyDamage` 与坏段清单。`bench ARCHIVE TEAM` 查看换人出处，`discipline ARCHIVE [GROUP]` 汇总已完赛的处罚，`lead ARCHIVE MATCH` 查询领先时间，`team ARCHIVE TEAM` 查询积分证据和赛程。
- `npm start -- compare BEFORE-ARCHIVE AFTER-ARCHIVE` 比较同一参赛范围两次检查的名次、比分变化与原始来源。

## 坏段隔离与复核

设备现在把裁判附注与动作证据打包在同一份比赛包里。普通附注是 `remark` 文字记录；裁判复核为 `review`，指向另一事件的序号并给出 `upheld`（维持）或 `overturned`（改判）结论。复核只能针对进球或红黄牌：改判进球会撤回该球及相应积分，改判红黄牌会撤销处罚并恢复球员在场。

单个坏段不再让整块资料失效。恢复器按记录边界逐条隔离：能定位边界但内容无法解析的记录被列入 `defects`，完好记录照常形成带出处（包摘要、偏移、序号）的技术简报。魔法字、版本、声明长度或记录边界本身损坏时仍然整体拒收，绝不会把坏字节当作空附注自动通过。

影响分类决定结论可用范围：

- 仅 `remark` 坏段：关键动作完整，确认后的进球、纪律和积分照常办理，`remarkOnlyDamage` 为真。
- `score`、`lineup` 或 `review` 坏段：技术简报照常输出，比赛在覆盖情况中进入 `blocked`，不显示确定积分，晋级不出确定人选；简报标注 `scoreConfirmed:false`。
- `discipline` 或 `review` 坏段：该场纪律进入 `unconfirmed` 清单；其他比赛以及本场已验证且未被改判的纪律处罚仍可在 `discipline` 中查询。
- 校验和不匹配但记录均可解析时按整体存疑处理（`checksum` 缺陷），同样不给确定积分。

后续正确材料可补交：无缺陷的新包（不同设备序号）会接管被隔离比赛的结论，并在隔离记录上写明 `repairedBy` 出处；坏包本身保留在隔离清单中。已确认证据不允许被后来的坏包覆盖，冲突仍需人工处理。

## 资料契约

赛程 JSON 的 `teams` 每项有 `id`、`group`、`name`、`sheet`。名单项包含运动员编号 `id`、球衣号 `jersey`、名字 `name`、资格标识 `eligible`。一场比赛有 `id`、`home`、`away`、独立登记号 `recorder`、半场时长 `half`、比赛时间上限 `maximum`、换人上限 `substitutions`、两队首发球衣号数组 `selections`。比赛组别取自球队。相同赛程中每两支队只安排一次交锋。

单场编辑记录声明 `match`、`recorder`、`serial` 及按写入顺序排列的 `actions`。每项有 `kind`、`second` 和可选的 `sequence`。阶段动作为 `start`、`half`、`resume`、`finish`。开场在零时刻，休息采用停止的比赛时钟，进球按当前有效球员确认，乌龙计入对方；换入者必须有资格且未曾上场。已被红牌或同场两黄罚下的球员不能参与后续动作。`remark` 携带不影响结论的附注文字；`review` 携带 `target`（被复核事件序号）与 `outcome`（`upheld` 或 `overturned`），只能复核进球与红黄牌，同一目标只能复核一次。具体字段可参考 `examples/sample.ts`。

单场包与证据合档分别带有版本、小端长度、内部条目范围和内容摘要。非法字段、截断、额外尾部、声明冲突均有独立报错。摘要供离线发现不一致，在信任的本地环境使用。已知设备许可取自另行准备的赛程资料。
