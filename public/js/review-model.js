// The server validates the same card IDs the overview can switch on and off.
export const homeCards = {
  cash: "30 天可用现金", budget: "预算剩余", debt: "当前负债", investments: "投资账户",
  agenda: "近期事项", alerts: "权益与库存提醒", goals: "目标进度",
  charts: "趋势与资产构成", recent: "最近消费", extras: "预算与专项账本",
};

export const reviewLabels = {
  income: "确认收入", spending: "支出与退款", investment: "投资损益", funding: "账本外净入金",
  stock: "库存与关联收付款", switch: "估值口径切换", premium: "库存估值差变动", adjustment: "盘点调整",
};

export const reviewNotes = {
  income: "已联动账户的收入，含到账工资和关联返现。",
  spending: "支出为负，退款按退回日冲回。信用消费在刷卡时计入。",
  investment: "按交易日计算账户变化减净入金。含分红、费用与持仓重估，跨日价格变化归到更新日。",
  funding: "只计未关联本账本现金账户的证券出入金。",
  stock: "按成本计入库、消耗、售出，再加关联收款或减实际付款。仅登记不会推算现金。",
  switch: "切换到估值或成本时，单列当时计入净资产的差额。",
  premium: "两端计入净资产的库存价值与成本之差的变化，已扣除口径切换。含价格和数量影响。",
  adjustment: "仅含手工认领的余额调整。补记的收入和消费已归入收支。",
};
