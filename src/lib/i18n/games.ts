// lib/i18n/games.ts — 小游戏（games.*）文案分片
// 契约见 docs/games-contract.md §10：通用 key 与 34 款内置游戏的 title/desc。
// 在 lib/i18n/index.ts 里合并进 translations。

export const gamesMessages: Record<string, { zh: string; en: string }> = {
  // ── 面板与列表 ──
  "games.title": { zh: "小游戏", en: "Games" },
  "games.subtitle": { zh: "经典小游戏，全部原生运行", en: "Classic mini games, all native" },

  // ── 游玩窗口设置 ──
  "games.windowMode": { zh: "游玩窗口", en: "Play window" },
  "games.windowMode.inline": { zh: "应用内占满", en: "In panel" },
  "games.windowMode.window": { zh: "独立窗口", en: "Standalone window" },
  "games.openWindowFailed": {
    zh: "打开游戏窗口失败：{error}",
    en: "Failed to open game window: {error}",
  },

  // ── 导入 / 刷新 / 删除 ──
  "games.import": { zh: "导入游戏", en: "Import game" },
  "games.importSuccess": { zh: "已导入「{name}」", en: 'Imported "{name}"' },
  "games.importFailed": { zh: "导入失败：{error}", en: "Import failed: {error}" },
  "games.importInvalidPick": { zh: "未选择文件", en: "No file selected" },
  "games.refresh": { zh: "重新扫描", en: "Rescan" },
  "games.delete": { zh: "删除", en: "Delete" },
  "games.deleteConfirm": {
    zh: "确定删除自定义游戏「{name}」？",
    en: 'Delete custom game "{name}"?',
  },
  "games.deleted": { zh: "已删除「{name}」", en: 'Deleted "{name}"' },
  "games.deleteFailed": { zh: "删除失败：{error}", en: "Delete failed: {error}" },
  "games.exportSuccess": { zh: "已导出到 {path}", en: "Exported to {path}" },
  "games.exportFailed": { zh: "导出失败：{error}", en: "Export failed: {error}" },

  // ── 自定义游戏区 ──
  "games.userGames": { zh: "自定义游戏", en: "Custom games" },
  "games.userEmpty": {
    zh: "还没有自定义游戏。点击「导入游戏」导入 .mychat-game 包，或把游戏目录放到 games/ 下。",
    en: "No custom games yet. Import a .mychat-game package or drop a game folder under games/.",
  },
  "games.userBadge": { zh: "自定义", en: "Custom" },

  // ── 游戏外壳通用文案 ──
  "games.best": { zh: "最高分", en: "Best" },
  "games.newRecord": { zh: "新纪录 {score}！", en: "New record {score}!" },
  "games.start": { zh: "开始", en: "Play" },
  "games.back": { zh: "返回", en: "Back" },
  "games.restart": { zh: "重开", en: "Restart" },
  "games.gameOver": { zh: "游戏结束", en: "Game over" },
  "games.score": { zh: "得分", en: "Score" },

  // ── 键位映射 ──
  "games.keymap": { zh: "键位", en: "Keys" },
  "games.keymapTitle": { zh: "键位映射", en: "Key bindings" },
  "games.keymapPress": { zh: "按下新按键…", en: "Press a key…" },
  "games.keymapReset": { zh: "恢复默认", en: "Reset to default" },
  "games.keymapHint": {
    zh: "点击「改键」后按下新按键，Esc 取消",
    en: "Click Rebind then press a new key, Esc to cancel",
  },
  "games.rebind": { zh: "改键", en: "Rebind" },

  // ── 错误 / 状态 ──
  "games.loadError": { zh: "游戏加载失败：{error}", en: "Failed to load game: {error}" },
  "games.scanErrors": { zh: "部分自定义游戏加载失败", en: "Some custom games failed to load" },

  // ── 动作名 ──
  "games.action.up": { zh: "上", en: "Up" },
  "games.action.down": { zh: "下", en: "Down" },
  "games.action.left": { zh: "左", en: "Left" },
  "games.action.right": { zh: "右", en: "Right" },
  "games.action.action": { zh: "操作", en: "Action" },
  "games.action.secondary": { zh: "次要操作", en: "Secondary" },
  "games.action.pause": { zh: "暂停", en: "Pause" },
  "games.action.restart": { zh: "重开", en: "Restart" },
  "games.action.rotate": { zh: "旋转", en: "Rotate" },
  "games.action.next": { zh: "下一个", en: "Next" },
  "games.action.prev": { zh: "上一个", en: "Previous" },
  "games.action.flag": { zh: "标记", en: "Flag" },
  "games.action.confirm": { zh: "确认", en: "Confirm" },
  "games.action.cancel": { zh: "取消", en: "Cancel" },

  // ── 代表作（5 款）──
  "games.snake.title": { zh: "贪吃蛇", en: "Snake" },
  "games.snake.desc": {
    zh: "控制小蛇吃食物变长，别撞墙也别咬到自己",
    en: "Eat food to grow longer without hitting walls or yourself.",
  },
  "games.g2048.title": { zh: "2048", en: "2048" },
  "games.g2048.desc": {
    zh: "滑动合并相同数字，冲上 2048 还能继续挑战",
    en: "Slide and merge matching tiles to reach 2048 and beyond.",
  },
  "games.breakout.title": { zh: "打砖块", en: "Breakout" },
  "games.breakout.desc": {
    zh: "移动挡板反弹小球，击碎所有砖块过关",
    en: "Bounce the ball with your paddle to smash every brick.",
  },
  "games.memory.title": { zh: "记忆翻牌", en: "Memory Match" },
  "games.memory.desc": {
    zh: "翻开卡牌记住位置，配对全部相同图案",
    en: "Flip cards to remember positions and match every pair.",
  },
  "games.minesweeper.title": { zh: "扫雷", en: "Minesweeper" },
  "games.minesweeper.desc": {
    zh: "根据数字线索找出所有地雷，首击必定安全",
    en: "Use number clues to flag every mine with a safe first click.",
  },

  // ── 街机 / 动作批（10 款）──
  "games.tetris.title": { zh: "俄罗斯方块", en: "Tetris" },
  "games.tetris.desc": {
    zh: "旋转落下七种方块，填满整行即可消除得分",
    en: "Rotate falling tetrominoes to clear full lines and score.",
  },
  "games.pong.title": { zh: "乒乓", en: "Pong" },
  "games.pong.desc": {
    zh: "操控左侧挡板与电脑对打乒乓，先得七分获胜",
    en: "Control the left paddle and be first to seven against the AI.",
  },
  "games.invaders.title": { zh: "太空侵略者", en: "Space Invaders" },
  "games.invaders.desc": {
    zh: "左右移动隐藏炮台，消灭不断下压的外星敌群",
    en: "Move and shoot to clear the descending alien fleet.",
  },
  "games.asteroids.title": { zh: "小行星", en: "Asteroids" },
  "games.asteroids.desc": {
    zh: "旋转飞船射击陨石，大陨石会分裂成小块",
    en: "Rotate, thrust and shoot asteroids that split when hit.",
  },
  "games.flappy.title": { zh: "飞翔小鸟", en: "Flappy Bird" },
  "games.flappy.desc": {
    zh: "点击或按空格让小鸟起飞，穿过水管障碍得分",
    en: "Tap or press Space to keep the bird flying through pipes.",
  },
  "games.doodle.title": { zh: "跳跳", en: "Doodle Jump" },
  "games.doodle.desc": {
    zh: "左右移动并自动弹跳，踩着平台越跳越高",
    en: "Move left and right to bounce higher on rising platforms.",
  },
  "games.runner.title": { zh: "跑酷", en: "Runner" },
  "games.runner.desc": {
    zh: "自动向前奔跑，及时跳跃或下蹲躲开障碍",
    en: "Run forward automatically, jumping or ducking past obstacles.",
  },
  "games.shooter.title": { zh: "打飞机", en: "Plane Shooter" },
  "games.shooter.desc": {
    zh: "移动战机自动连射，击落敌机并躲避碰撞",
    en: "Fly your ship, auto-fire at enemies and dodge collisions.",
  },
  "games.frogger.title": { zh: "青蛙过河", en: "Frogger" },
  "games.frogger.desc": {
    zh: "躲开车流，跳上浮木，安全回到对岸得分",
    en: "Dodge traffic, ride logs and hop safely to the far bank.",
  },
  "games.whack.title": { zh: "打地鼠", en: "Whack-a-Mole" },
  "games.whack.desc": {
    zh: "三十秒内点击冒头的地鼠，手快得分高",
    en: "Click moles as they pop up and score as many as you can in 30 seconds.",
  },

  // ── 益智批（9 款）──
  "games.fifteen.title": { zh: "数字华容道", en: "Fifteen Puzzle" },
  "games.fifteen.desc": {
    zh: "滑动数字方块，把一到十五按顺序还原",
    en: "Slide numbered tiles to restore them in order from 1 to 15.",
  },
  "games.lightsout.title": { zh: "关灯游戏", en: "Lights Out" },
  "games.lightsout.desc": {
    zh: "点击翻转十字相邻的灯，把所有灯全部熄灭",
    en: "Toggle a cross of lights to turn every light off.",
  },
  "games.maze.title": { zh: "迷宫", en: "Maze" },
  "games.maze.desc": {
    zh: "用方向键在随机迷宫中穿行，找到出口得分",
    en: "Navigate a random maze with the arrow keys to reach the exit.",
  },
  "games.sokoban.title": { zh: "推箱子", en: "Sokoban" },
  "games.sokoban.desc": {
    zh: "推动箱子到目标点，三关递进，还能撤销重来",
    en: "Push crates onto targets across three levels with undo.",
  },
  "games.sudoku.title": { zh: "数独", en: "Sudoku" },
  "games.sudoku.desc": {
    zh: "按数独规则填入一到九，每行每列每宫不重复",
    en: "Fill the grid so every row, column and box has 1 to 9.",
  },
  "games.match3.title": { zh: "三消", en: "Match 3" },
  "games.match3.desc": {
    zh: "交换相邻宝石，连成三个以上即可消除得分",
    en: "Swap adjacent gems to line up three or more and score.",
  },
  "games.hanoi.title": { zh: "汉诺塔", en: "Tower of Hanoi" },
  "games.hanoi.desc": {
    zh: "把整叠圆盘挪到另一根柱子，大盘不能压小盘",
    en: "Move the whole stack to another peg, never placing big on small.",
  },
  "games.twentyfour.title": { zh: "24 点", en: "24 Game" },
  "games.twentyfour.desc": {
    zh: "用四个数字和加减乘除，凑出二十四点答案",
    en: "Combine four numbers with arithmetic to make exactly 24.",
  },
  "games.guess.title": { zh: "猜数字", en: "Guess the Number" },
  "games.guess.desc": {
    zh: "猜一个一到一百之间的数，二分提示大小计分",
    en: "Guess a number from 1 to 100 and score by fewer attempts.",
  },

  // ── 棋牌 / 文字 / 反应批（10 款）──
  "games.tictactoe.title": { zh: "井字棋", en: "Tic-Tac-Toe" },
  "games.tictactoe.desc": {
    zh: "三子连线即可获胜，挑战不会输的电脑对手",
    en: "Line up three marks to win against an unbeatable AI.",
  },
  "games.connect4.title": { zh: "四子棋", en: "Connect Four" },
  "games.connect4.desc": {
    zh: "轮流投子连成四颗一线，抢先连成即获胜",
    en: "Drop discs to connect four in a row before the AI does.",
  },
  "games.gomoku.title": { zh: "五子棋", en: "Gomoku" },
  "games.gomoku.desc": {
    zh: "在十五路棋盘上连成五子，和电脑对弈",
    en: "Place stones on a 15x15 board to connect five against the AI.",
  },
  "games.reversi.title": { zh: "黑白棋", en: "Reversi" },
  "games.reversi.desc": {
    zh: "夹住对手棋子将其翻面，终局棋子多者获胜",
    en: "Flip opponent pieces by trapping them, finishing with the most stones.",
  },
  "games.blackjack.title": { zh: "21 点", en: "Blackjack" },
  "games.blackjack.desc": {
    zh: "尽量让手牌点数接近二十一且不爆牌，庄家十七停牌",
    en: "Get close to 21 without busting while the dealer stands at 17.",
  },
  "games.hangman.title": { zh: "猜单词", en: "Hangman" },
  "games.hangman.desc": {
    zh: "猜出隐藏单词，猜错六次就游戏结束",
    en: "Guess the hidden word one letter at a time with six mistakes allowed.",
  },
  "games.simon.title": { zh: "记忆序列", en: "Simon Says" },
  "games.simon.desc": {
    zh: "记住并复现越来越长的灯光与声音序列",
    en: "Watch and repeat the ever-growing sequence of lights and tones.",
  },
  "games.typing.title": { zh: "打字练习", en: "Typing Practice" },
  "games.typing.desc": {
    zh: "六十秒内尽量快速准确地输入单词，比拼速度",
    en: "Type the shown words as quickly and accurately as you can in 60 seconds.",
  },
  "games.reaction.title": { zh: "反应测试", en: "Reaction Test" },
  "games.reaction.desc": {
    zh: "等信号变绿再尽快点击，用时越短成绩越高",
    en: "Click as soon as the light turns green; faster reactions score higher.",
  },
  "games.aim.title": { zh: "瞄准训练", en: "Aim Trainer" },
  "games.aim.desc": {
    zh: "三十秒内尽快点中随机出现的靶点，命中越多越好",
    en: "Hit as many randomly appearing targets as you can in 30 seconds.",
  },

  // ── 游戏内通用 UI 文案 ──
  "games.ui.youWin": { zh: "你赢了！", en: "You win!" },
  "games.ui.youLose": { zh: "你输了", en: "You lose" },
  "games.ui.aiWins": { zh: "电脑赢了", en: "Computer wins" },
  "games.ui.draw": { zh: "平局", en: "Draw" },
  "games.ui.yourTurn": { zh: "你的回合", en: "Your turn" },
  "games.ui.tapToStart": { zh: "点击开始", en: "Click to start" },
  "games.ui.watch": { zh: "注意看…", en: "Watch closely…" },
  "games.ui.hit": { zh: "要牌", en: "Hit" },
  "games.ui.stand": { zh: "停牌", en: "Stand" },
  "games.ui.hitOrStand": { zh: "要牌或停牌", en: "Hit or stand" },
  "games.ui.dealer": { zh: "庄家", en: "Dealer" },
  "games.ui.you": { zh: "你", en: "You" },

  // ── 各游戏内嵌文案 ──
  "games.aim.hits": { zh: "命中 {hits}", en: "Hits {hits}" },
  "games.aim.hint": {
    zh: "30 秒内点中尽可能多的靶点",
    en: "Hit as many targets as you can in 30 seconds",
  },
  "games.gomoku.yourTurn": { zh: "你的回合（黑）", en: "Your turn (Black)" },
  "games.guess.tooHigh": { zh: "太大", en: "Too high" },
  "games.guess.tooLow": { zh: "太小", en: "Too low" },
  "games.hangman.won": { zh: "你猜对了！", en: "You got it!" },
  "games.hangman.answer": { zh: "答案是 {word}", en: "The answer is {word}" },
  "games.hangman.wrongCount": { zh: "错误 {wrong}/{max}", en: "Wrong {wrong}/{max}" },
  "games.hangman.hintLabel": {
    zh: "提示：{hint}（{count} 个字母）",
    en: "Hint: {hint} ({count} letters)",
  },
  "games.hangman.hint.apple": { zh: "苹果", en: "Apple" },
  "games.hangman.hint.tiger": { zh: "老虎", en: "Tiger" },
  "games.hangman.hint.river": { zh: "河流", en: "River" },
  "games.hangman.hint.piano": { zh: "钢琴", en: "Piano" },
  "games.hangman.hint.bread": { zh: "面包", en: "Bread" },
  "games.hangman.hint.cloud": { zh: "云", en: "Cloud" },
  "games.hangman.hint.train": { zh: "火车", en: "Train" },
  "games.hangman.hint.sugar": { zh: "糖", en: "Sugar" },
  "games.hangman.hint.orange": { zh: "橙子", en: "Orange" },
  "games.hangman.hint.castle": { zh: "城堡", en: "Castle" },
  "games.hangman.hint.garden": { zh: "花园", en: "Garden" },
  "games.hangman.hint.rocket": { zh: "火箭", en: "Rocket" },
  "games.hangman.hint.winter": { zh: "冬天", en: "Winter" },
  "games.hangman.hint.monkey": { zh: "猴子", en: "Monkey" },
  "games.hangman.hint.forest": { zh: "森林", en: "Forest" },
  "games.hangman.hint.bridge": { zh: "桥梁", en: "Bridge" },
  "games.hangman.hint.window": { zh: "窗户", en: "Window" },
  "games.hangman.hint.pencil": { zh: "铅笔", en: "Pencil" },
  "games.hangman.hint.silver": { zh: "银色", en: "Silver" },
  "games.hangman.hint.flower": { zh: "花朵", en: "Flower" },
  "games.reaction.bestMs": { zh: "最佳 {value}", en: "Best {value}" },
  "games.reaction.idleHint": {
    zh: "变绿后尽快点击，或按空格 / 回车",
    en: "Click as soon as it turns green, or press Space / Enter",
  },
  "games.reaction.waiting": { zh: "等待绿色…", en: "Wait for green…" },
  "games.reaction.waitingHint": {
    zh: "别急着点，现在点算失败",
    en: "Don't click yet — clicking now counts as a failure",
  },
  "games.reaction.go": { zh: "现在点击！", en: "Click now!" },
  "games.reaction.early": { zh: "太早了！", en: "Too soon!" },
  "games.reaction.tryAgain": { zh: "点击再来一次", en: "Click to try again" },
  "games.reversi.count": { zh: "黑 {black} : 白 {white}", en: "Black {black} : White {white}" },
  "games.simon.level": { zh: "第 {level} 关", en: "Level {level}" },
  "games.simon.yourTurn": {
    zh: "轮到你了 {progress}/{total}",
    en: "Your turn {progress}/{total}",
  },
  "games.tictactoe.yourTurn": { zh: "你的回合 (X)", en: "Your turn (X)" },
  "games.typing.words": { zh: "词数 {count}", en: "Words {count}" },
  "games.typing.hint": {
    zh: "60 秒内输入显示出来的单词，回车或空格确认",
    en: "Type the shown words within 60 seconds; press Enter or Space to confirm",
  },
  "games.typing.placeholder": {
    zh: "输入后回车 / 空格确认",
    en: "Type, then Enter / Space to confirm",
  },
  "games.typing.scoreWords": { zh: "{score} 词", en: "{score} words" },
};
