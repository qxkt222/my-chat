// lib/character-card.ts — 酒馆(SillyTavern)角色卡解析与导出(纯函数,无 Tauri 依赖)
//
// 支持:
//  - JSON 卡:V1(扁平 6 字段)/ V2({spec:"chara_card_v2",data})/ V3(同结构,spec 不同)
//  - PNG 卡:文件尾部追加 "chara_card_v2"/"chara_card_v3" 魔数 + JSON(魔数前 = 头像原图);
//    无魔数时回退扫描 PNG tEXt 块(keyword="chara")。
//  - character_book:酒馆部分卡用单数 key 字段,统一规整为 keys 数组。

export * from "./character-card/lore";
export * from "./character-card/json";
export * from "./character-card/png";
export * from "./character-card/export";
