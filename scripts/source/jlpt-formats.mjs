// The shape of the real exam, 大問 by 大問.

// What the 分科練習 page adds to each 読解／聴解 大問: a Chinese name, the minutes to
// allow, and how to go about it.
export const MEDIA_FORMATS = {
  tanbun: { labelZh: "短文理解", minutes: 3, hintZh: "先看標題與最後一句，通常就是這篇要你做的事。" },
  chuubun: { labelZh: "中文理解", minutes: 7, hintZh: "一篇三題，常問理由與指示詞；讀到「そのため」「これ」時標記它指什麼。" },
  choubun: { labelZh: "長文理解", minutes: 10, hintZh: "一篇四題，照段落順序出題；讀完一段先答一題再往下。" },
  tougou: { labelZh: "統合理解", minutes: 8, hintZh: "Ａ、Ｂ兩篇一組，先各抓一句主張，再比對兩人「哪裡同、哪裡不同」。" },
  shuchou: { labelZh: "主張理解", minutes: 11, hintZh: "找作者的立場句：「〜べきだ」「〜のではないか」「〜と考える」。" },
  jouhou: { labelZh: "資訊檢索", minutes: 6, hintZh: "不要從頭讀。先看題目給的條件，再回表格找符合的那一列。" },
  kadai: { labelZh: "課題理解", minutes: 3, hintZh: "題目會先唸一次。對話裡會提到好幾件事，只有一件是「接下來要做的」。" },
  point: { labelZh: "重點理解", minutes: 3, hintZh: "題目會先唸一次，並有時間讀選項；只抓題目問的那一點，其他都可以放掉。" },
  gaiyou: { labelZh: "概要理解", minutes: 3, hintZh: "題目和選項都不會印出來。聽完先問自己「他到底想說什麼」。" },
  hatsuwa: { labelZh: "發話表現", minutes: 1, hintZh: "聽完情境，從三句話裡選「這時候該說什麼」；注意敬語與授受動詞的方向。" },
  sokuji: { labelZh: "即時應答", minutes: 1, hintZh: "一句話配三個回答，全部用聽的；聽句尾的語氣。" },
  tougouListening: { labelZh: "統合理解", minutes: 4, hintZh: "長對話會比較好幾個選擇，邊聽邊記每一項的條件與誰的意見。" },
};

/**
 * The whole paper, every 大問 in order — what a 全題型模考 has to contain.
 *
 * Which 大問 exist, and the `chars` each 読解 passage aims for, are from the official
 * 「大問のねらい」 for N3 and N2 (N3 短文 is 150〜200字 there, so its middle) and the 試験科目と問題の構成 table (2025 edition, no
 * change announced since). The counts are counted off the official 公式問題集 第二集
 * (2018), which says it holds about as many questions as a real sitting; the test
 * makers note that a given sitting can differ by a question or two.
 *
 * `options` is 3 where the real paper reads three choices aloud and prints none.
 * `heard` marks the parts whose question and choices are only ever heard.
 */
export const FULL_PAPER = {
  N3: [
    { key: "kanji", section: "文字・語彙", type: "漢字読み", count: 8, instruction: "＿＿＿の言葉の読み方として最もよいものを、一つ選びなさい。" },
    { key: "orthography", section: "文字・語彙", type: "表記", count: 6, instruction: "＿＿＿の言葉を漢字で書くとき、最もよいものを、一つ選びなさい。" },
    { key: "bunmyaku", section: "文字・語彙", type: "文脈規定", count: 11, instruction: "（　）に入れるのに最もよいものを、一つ選びなさい。" },
    { key: "iikae", section: "文字・語彙", type: "言い換え類義", count: 5, instruction: "＿＿＿に意味が最も近いものを、一つ選びなさい。" },
    { key: "youhou", section: "文字・語彙", type: "用法", count: 5, instruction: "次の言葉の使い方として最もよいものを、一つ選びなさい。" },
    { key: "bunpou", section: "文法", type: "文法形式の判断", count: 13, instruction: "（　）に入れるのに最もよいものを、一つ選びなさい。" },
    { key: "kumitate", section: "文法", type: "文の組み立て", count: 5, instruction: "★ に入る最もよいものを、一つ選びなさい。" },
    { key: "bunshou", section: "文法", type: "文章の文法", count: 5, instruction: "文章全体の内容を考えて、【　】の中に入る最もよいものを、一つ選びなさい。" },
    { key: "tanbun", section: "読解", type: "内容理解（短文）", count: 4, chars: 175, instruction: "次の文章を読んで、質問に答えなさい。" },
    { key: "chuubun", section: "読解", type: "内容理解（中文）", count: 6, chars: 350, instruction: "次の文章を読んで、質問に答えなさい。" },
    { key: "choubun", section: "読解", type: "内容理解（長文）", count: 4, chars: 550, instruction: "次の文章を読んで、質問に答えなさい。" },
    { key: "jouhou", section: "読解", type: "情報検索", count: 2, chars: 600, instruction: "次の案内を見て、質問に答えなさい。" },
    { key: "kadai", section: "聴解", type: "課題理解", count: 6, instruction: "まず質問を聞いて、それから話を聞いて、最もよいものを一つ選びなさい。" },
    { key: "point", section: "聴解", type: "ポイント理解", count: 6, instruction: "まず質問を聞いて、選択肢を読んでから話を聞き、最もよいものを一つ選びなさい。" },
    { key: "gaiyou", section: "聴解", type: "概要理解", count: 3, heard: true, instruction: "話を聞いてから、質問と選択肢を聞いて、最もよいものを一つ選びなさい。" },
    { key: "hatsuwa", section: "聴解", type: "発話表現", count: 4, options: 3, heard: true, instruction: "説明と質問を聞いて、最もよいものを一つ選びなさい。" },
    { key: "sokuji", section: "聴解", type: "即時応答", count: 9, options: 3, heard: true, instruction: "まず文を聞いて、それに対する返事を聞いて、最もよいものを一つ選びなさい。" },
  ],
  N2: [
    { key: "kanji", section: "文字・語彙", type: "漢字読み", count: 5, instruction: "＿＿＿の言葉の読み方として最もよいものを、一つ選びなさい。" },
    { key: "orthography", section: "文字・語彙", type: "表記", count: 5, instruction: "＿＿＿の言葉を漢字で書くとき、最もよいものを、一つ選びなさい。" },
    { key: "gokeisei", section: "文字・語彙", type: "語形成", count: 5, instruction: "（　）に入れるのに最もよいものを、一つ選びなさい。" },
    { key: "bunmyaku", section: "文字・語彙", type: "文脈規定", count: 7, instruction: "（　）に入れるのに最もよいものを、一つ選びなさい。" },
    { key: "iikae", section: "文字・語彙", type: "言い換え類義", count: 5, instruction: "＿＿＿の言葉に意味が最も近いものを、一つ選びなさい。" },
    { key: "youhou", section: "文字・語彙", type: "用法", count: 5, instruction: "次の言葉の使い方として最もよいものを、一つ選びなさい。" },
    { key: "bunpou", section: "文法", type: "文法形式の判断", count: 12, instruction: "（　）に入れるのに最もよいものを、一つ選びなさい。" },
    { key: "kumitate", section: "文法", type: "文の組み立て", count: 5, instruction: "★ に入る最もよいものを、一つ選びなさい。" },
    { key: "bunshou", section: "文法", type: "文章の文法", count: 5, instruction: "文章全体の内容を考えて、【　】の中に入る最もよいものを、一つ選びなさい。" },
    { key: "tanbun", section: "読解", type: "内容理解（短文）", count: 5, chars: 200, instruction: "次の文章を読んで、後の問いに対する答えとして最もよいものを、一つ選びなさい。" },
    { key: "chuubun", section: "読解", type: "内容理解（中文）", count: 9, chars: 500, instruction: "次の文章を読んで、後の問いに対する答えとして最もよいものを、一つ選びなさい。" },
    { key: "tougou", section: "読解", type: "統合理解", count: 2, chars: 600, instruction: "次のＡとＢの文章を読んで、後の問いに対する答えとして最もよいものを、一つ選びなさい。" },
    { key: "shuchou", section: "読解", type: "主張理解（長文）", count: 3, chars: 900, instruction: "次の文章を読んで、後の問いに対する答えとして最もよいものを、一つ選びなさい。" },
    { key: "jouhou", section: "読解", type: "情報検索", count: 2, chars: 700, instruction: "次の案内を見て、後の問いに対する答えとして最もよいものを、一つ選びなさい。" },
    { key: "kadai", section: "聴解", type: "課題理解", count: 5, instruction: "まず質問を聞いて、それから話を聞いて、最もよいものを一つ選びなさい。" },
    { key: "point", section: "聴解", type: "ポイント理解", count: 6, instruction: "まず質問を聞いて、選択肢を読んでから話を聞き、最もよいものを一つ選びなさい。" },
    { key: "gaiyou", section: "聴解", type: "概要理解", count: 5, heard: true, instruction: "話を聞いてから、質問と選択肢を聞いて、最もよいものを一つ選びなさい。" },
    { key: "sokuji", section: "聴解", type: "即時応答", count: 12, options: 3, heard: true, instruction: "まず文を聞いて、それに対する返事を聞いて、最もよいものを一つ選びなさい。" },
    { key: "tougouListening", section: "聴解", type: "統合理解", count: 4, instruction: "長めの話を聞いて、最もよいものを一つ選びなさい。" },
  ],
};
