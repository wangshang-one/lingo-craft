// Every entry contains Chinese, English and Japanese in that order.
export const messages = {
  settingSaveFailed: [
    '未能保存此设置。',
    'Could not save this setting.',
    '設定を保存できませんでした。'
  ],
  spaceTitle: ['声音与录音空间', 'Audio storage', '音声と録音の保存領域'],
  spaceDescription: [
    '未保留的录音在这台电脑上累计使用 30 天后，下次使用时会移除。待评测的录音会留下。',
    'Unkept recordings are removed on the next day of use after 30 days on this computer. Recordings awaiting assessment stay.',
    '保持していない録音は、この端末での利用日数が30日に達した次の利用日に削除されます。採点待ちの録音は残ります。'
  ],
  spaceRecordings: ['普通录音', 'Recordings', '通常の録音'],
  spaceKept: ['已保留', 'Kept', '保持中'],
  spaceAudio: ['朗读音频', 'Read-aloud audio', '読み上げ音声'],
  spaceWaiting: ['等待存入文件夹', 'Waiting for the folder', 'フォルダーへの保存待ち'],
  spaceCopying: ['正在保留', 'Being kept', '保持処理中'],
  spaceFailed: [
    '操作未完成，请检查文件夹和录音状态后重试。',
    'Could not complete this action. Check the folder and recording status and try again.',
    '操作を完了できませんでした。フォルダーと録音の状態を確認して、もう一度お試しください。'
  ],
  spaceUnknown: ['未知', 'Unknown', '不明'],
  spaceDeleted: ['已从文件夹删除', 'Deleted from the folder', 'フォルダーから削除済み'],
  spaceExpired: [
    '已在使用 30 天后移除',
    'Removed after 30 days of use',
    '利用日数が30日に達したため削除済み'
  ],
  spaceMissing: ['文件夹中没有这段录音', 'Not in the folder', 'フォルダーにありません'],
  spacePending: ['待评测', 'Pending assessment', '採点待ち'],
  spaceKeep: ['保留', 'Keep', '保持'],
  spaceUnkeep: ['取消保留', 'Unkeep', '保持を解除'],
  spaceDelete: ['删除', 'Delete', '削除'],
  spaceEmpty: ['还没有录音。', 'No recordings yet.', '録音はまだありません。'],
  spacePrevious: ['上一页', 'Previous', '前へ'],
  spaceNext: ['下一页', 'Next', '次へ'],
  spaceConfirm: [
    '从这个文件夹删除这段录音？',
    'Delete this recording from this folder?',
    'このフォルダーから録音を削除しますか？'
  ],
  spaceScores: [
    '评分和反馈会保留。',
    'Scores and feedback will stay.',
    '採点結果とフィードバックは残ります。'
  ],
  spaceCancel: ['取消', 'Cancel', 'キャンセル'],
  audioUnreadable: [
    '无法读取朗读音频。尚未请求生成，重新生成可能收费。',
    'Cannot check or play the audio. No service was called. Making it again may cost money.',
    '音声を確認または再生できません。サービスは呼び出していません。再生成には料金がかかる場合があります。'
  ],
  audioDamaged: ['录音已损坏。', 'The recording is damaged.', '録音が損傷しています。'],
  audioReadFailed: [
    '暂时无法读取录音。',
    'The recording cannot be read right now.',
    '現在、録音を読み込めません。'
  ],
  speakAgain: ['重新生成', 'Make it again', '再生成'],
  s3PrintedPage: ['印刷页码 {page}', 'Printed page {page}', '印刷ページ {page}'],
  s3ReadingLanguage: ['选区朗读语言', 'Selection speech language', '選択範囲の音声言語'],
  s3ReadingActions: ['朗读 / 跟读选句', 'Read / practise selection', '選択文の読み上げ・音読練習'],
  s3ReadingTooLong: [
    '请缩小选区至 {max} 字以内；不会截断或批量生成。',
    'Select up to {max} characters; text is not truncated or generated in batches.',
    '{max}文字以内を選択してください。切り詰め・一括生成はしません。'
  ],
  s3SelectedText: ['原始选区', 'Original selection', '元の選択範囲'],
  s3Source: ['{name} · 第 {page} 页', '{name} · page {page}', '{name} · {page}ページ'],
  s3ResubmitRecording: [
    '用原请求重试这次录音',
    'Retry this recording with the same request',
    '同じリクエストでこの録音を再試行'
  ],
  n2Search: ['搜索标题与正文', 'Search titles and text', 'タイトル・本文を検索'],
  n2Active: ['全部笔记', 'All notes', 'すべてのノート'],
  n2Trash: ['回收站', 'Trash', 'ゴミ箱'],
  n2TrashEmpty: ['回收站是空的。', 'The trash is empty.', 'ゴミ箱は空です。'],
  n2Delete: ['移到回收站', 'Move to Trash', 'ゴミ箱に移動'],
  n2Restore: ['恢复这篇笔记', 'Restore this note', 'このノートを復元'],
  n2RestoreShort: ['恢复', 'Restore', '復元'],
  n2Purge: ['永久删除', 'Delete forever', '完全に削除'],
  n2PurgeTitle: [
    '永久删除"{title}"？',
    'Delete "{title}" forever?',
    '「{title}」を完全に削除しますか？'
  ],
  n2PurgeBody: [
    '这篇笔记和它的全部历史版本会在所有电脑上删除，不能恢复。其他笔记里指向它的链接会显示为找不到。以前做的完整备份里仍然保留。',
    'This note and all its earlier versions are deleted on every computer and cannot be restored. Links to it from other notes will show as missing. Complete backups made earlier still contain it.',
    'このノートとすべての履歴がすべてのコンピューターで削除され、元に戻せません。他のノートからのリンクは見つからない表示になります。以前の完全バックアップには残ります。'
  ],
  n2DeletedNote: [
    '这篇笔记在回收站里；恢复后可继续编辑，图片和历史仍保留。',
    'This note is in the trash. Restore it to edit; images and history are kept.',
    'このノートはゴミ箱にあります。復元すると編集できます。画像と履歴は保持しています。'
  ],
  n2LifeFailed: [
    '操作未确认。草稿仍在；请先解决保存或版本冲突，再重试。',
    'Operation unconfirmed. Your draft remains; resolve saving or version conflicts and retry.',
    '操作を確認できません。下書きは保持しています。保存・版の競合を解決して再試行してください。'
  ],
  n2LeaveBlocked: [
    '尚未确认保存或恢复成功，当前草稿已保留。请解决提示后重试。',
    'Saving or restoring is unconfirmed. The current draft is retained. Resolve the notice and retry.',
    '保存・復元を確認できません。現在の下書きは保持しています。通知を確認して再試行してください。'
  ],
  n2TargetMissing: [
    '无法打开目标；它可能已不存在或暂时无法读取。当前笔记和链接仍保留。',
    'Cannot open the target. It may be missing or temporarily unavailable. Your note and link remain.',
    'リンク先を開けません。存在しないか、一時的に読み取れない可能性があります。ノートとリンクは保持しています。'
  ],
  n2NoResults: ['没有匹配的笔记。', 'No matching notes.', '一致するノートはありません。'],
  n2More: ['加载更多', 'Load more', 'さらに表示'],
  n2Backlinks: ['链接至此', 'Links to this note', 'このノートへのリンク'],
  n2NoBacklinks: [
    '还没有其他笔记链接至此。',
    'No other notes link here yet.',
    '他のノートからのリンクはまだありません。'
  ],
  n2ConflictNotice: ['有未读冲突副本', 'Unread conflict copy', '未読の競合コピーあり'],
  n2OpenCopy: ['查看冲突副本', 'View conflict copy', '競合コピーを開く'],
  n2OpenOriginal: ['查看原笔记', 'View original note', '元のノートを開く'],
  n2MarkRead: ['标记已读', 'Mark read', '既読にする'],
  n2InsertImage: ['插入图片', 'Insert image', '画像を挿入'],
  n2ReplaceImage: ['替换此图', 'Replace image', 'この画像を置換'],
  n2ImageAlt: ['图片说明', 'Image description', '画像の説明'],
  n2ImageWidth: ['显示宽度（像素）', 'Display width (pixels)', '表示幅（ピクセル）'],
  n2ImageLimit: [
    'PNG / JPEG / WebP，≤10 MiB、≤2000 万像素，仅静态图片。',
    'Static PNG / JPEG / WebP, up to 10 MiB and 20 million pixels.',
    '静止画 PNG / JPEG / WebP、10 MiB・2000 万画素まで。'
  ],
  n2Importing: ['正在检查并插入图片…', 'Checking and inserting image…', '画像を確認して挿入中…'],
  n2ImageFailed: [
    '图片未插入。请检查图片格式或重试。',
    'The image could not be inserted. Check the format or try again.',
    '画像を挿入できませんでした。形式を確認するか、もう一度お試しください。'
  ],
  n2ImageKept: [
    '粘贴的图片还保留在此页。',
    'The pasted image is still on this page.',
    '貼り付けた画像はこのページに残っています。'
  ],
  n2MissingImage: [
    '文件夹中没有这张图片',
    'Image missing from the folder',
    'フォルダーに画像がありません'
  ],
  n2DamagedImage: ['图片已损坏', 'Image damaged', '画像が壊れています'],
  n2UnreadableImage: [
    '暂时无法读取图片',
    'Cannot read this image right now',
    '今は画像を読み取れません'
  ],
  n2InsertLink: ['链接到笔记', 'Link to a note', 'ノートへのリンク'],
  n2FindLink: ['查找要链接的笔记', 'Find a note to link', 'リンク先のノートを検索'],
  n2LinkHint: [
    '最多显示 50 篇，请输入更多文字缩小范围。链接保留选中时的名称，改名后仍指向同一笔记。',
    'Up to 50 results; refine your search. The label stays as chosen; renaming keeps the same target.',
    '最大50件表示します。検索を絞り込んでください。表示名は選択時のまま、改名後も同じノートを指します。'
  ],
  n2Cancel: ['取消', 'Cancel', 'キャンセル'],
  r2SpeechSetup: [
    '请先在“设置 → 语音服务”配置朗读；播放失败或跳过不会记录作答。',
    'Configure read-aloud in Settings → Voice services first. Failed playback and skipping record no answer.',
    '先に「設定 → 音声サービス」で読み上げを設定してください。再生失敗・スキップは回答に数えません。'
  ],
  r2SkippedOnly: [
    '本轮有题目已跳过；返回设置再开始可重新尝试。跳过不记作答。',
    'Some questions were skipped. Return to settings and start again to retry; skipping records no answer.',
    'この回でスキップした問題があります。設定に戻り再開すると再試行できます。回答には数えません。'
  ],
  r2Retry: ['重试', 'Retry', '再試行'],
  r2Save: ['保存', 'Save', '保存'],
  r2Recognition: ['认读', 'Recognition', '認読'],
  r2Recall: ['看释义想单词', 'Recall from meaning', '意味から単語を思い出す'],
  r2Listening: ['听音选词', 'Listen and choose', '音声を聞いて選ぶ'],
  r2Practice: ['开始复习', 'Practice', '復習'],
  r2Statistics: ['统计', 'Statistics', '統計'],
  r2QuestionType: ['练习题型', 'Question type', '問題形式'],
  r2NewExercise: ['此题型首次练习', 'First practice in this format', 'この形式で初めての練習'],
  r2Examples: [
    '使用已保存例句或原文摘录',
    'Use saved examples or excerpts',
    '保存した例文・原文を使う'
  ],
  r2NewLimit: ['每日新词', 'New words per day', '1日の新出単語'],
  r2LimitHint: [
    '0–100；0 表示只复习旧词。切换题型不重复算新词。',
    '0–100; 0 reviews introduced words only. A word counts once across formats.',
    '0～100。0 は既習語のみ。形式を変えても同じ単語は重複計上しません。'
  ],
  r2Saved: ['已保存', 'Saved', '保存しました'],
  r2NewToday: [
    '今日新学 {count} / {limit} 词',
    'New words today: {count} / {limit}',
    '今日の新出単語：{count} / {limit}'
  ],
  r2Start: ['开始复习', 'Start practice', '復習を始める'],
  r2Exit: ['返回复习设置', 'Back to practice settings', '復習設定に戻る'],
  r2Undo: ['撤销上次作答', 'Undo last answer', '直前の回答を取り消す'],
  r2UndoWord: ['撤销上次：{word}', 'Undo last: {word}', '直前を取り消す：{word}'],
  r2UndoDiscard: [
    '撤销会放弃当前尚未提交的答案，并回到上一题。继续吗？',
    'Undo discards the current unsubmitted answer and returns to the previous question. Continue?',
    '現在の未送信の回答を破棄して前の問題に戻ります。続けますか？'
  ],
  r2UndoFailed: [
    '撤销未能确认，请用原操作重试。当前题目已保留。',
    'Undo could not be confirmed. Retry the same operation; the current question is preserved.',
    '取り消しを確認できませんでした。同じ操作を再試行できます。現在の問題は保持されます。'
  ],
  r2SaveFailed: [
    '保存未能确认，请重试原操作；不会重复记录。',
    'Save could not be confirmed. Retry the same operation without recording it twice.',
    '保存を確認できませんでした。同じ操作の再試行で重複記録はしません。'
  ],
  r2Stale: [
    '题目或今日额度已变化，答案没有保存。',
    'The question or daily allowance changed. Your answer was not saved.',
    '問題または本日の上限が変わったため、回答は保存されませんでした。'
  ],
  r2Reload: ['重新加载题目', 'Reload question', '問題を再読み込み'],
  r2PlayFirst: [
    '先点击朗读，听完后选择你听到的词。',
    'Play the audio, then choose the word you heard.',
    '再生して最後まで聞き、聞こえた単語を選んでください。'
  ],
  r2Check: ['核对答案', 'Check answer', '答え合わせ'],
  r2Skip: ['跳过此题', 'Skip question', 'この問題をスキップ'],
  r2SourceExample: ['已保存例句', 'Saved example', '保存した例文'],
  r2SourceExcerpt: ['原文摘录', 'Source excerpt', '原文の抜粋'],
  r2Correct: [
    '选择正确，请评价记忆难度。',
    'Correct. Rate how difficult it was to remember.',
    '正解です。思い出す難しさを評価してください。'
  ],
  r2Incorrect: [
    '选择错误；这次按“重来”记录。',
    'Incorrect; record this answer as “Again”.',
    '不正解です。「もう一度」で記録してください。'
  ],
  r2Unavailable: [
    '此题型暂时没有可用题目',
    'No questions available in this format',
    'この形式で使える問題がありません'
  ],
  r2NeedChoices: [
    '需要四个可区分的已收藏词，且不能同音或释义明显相同。可以改用其他题型。',
    'Four distinct saved words are needed, excluding homophones and clearly overlapping meanings. Try another format.',
    '同音・明らかな同義を避けた4つの登録語が必要です。別の形式を選べます。'
  ],
  r2NeedMeanings: [
    '当前候选缺少可靠释义，可以使用认读题。',
    'These candidates lack reliable meanings. Recognition remains available.',
    '候補に信頼できる語義がありません。認読形式は使えます。'
  ],
  r2All: ['全部题型', 'All formats', 'すべての形式'],
  r2ReviewsToday: ['今日作答次数', 'Answers today', '今日の回答数'],
  r2WordsToday: ['今日新学词数', 'New words today', '今日の新出単語数'],
  r2SevenDays: ['近 7 天作答次数', 'Answers in the last 7 days', '直近7日の回答数'],
  r2LocalDates: [
    '按此电脑的本地日期统计（{zone}），没有作答的日期显示 0。',
    'Local dates on this computer ({zone}); days without answers show 0.',
    'この端末の現地日付（{zone}）で集計。回答のない日は0です。'
  ],
  r2Ratings: ['今日评分分布', 'Today’s ratings', '今日の評価の内訳'],
  r2StatsHint: [
    '撤销的作答不计入。不同题型不混算正确率；新词按词条首次引入计数。',
    'Undone answers are excluded. Formats are not combined into an accuracy score; new words count their first introduction.',
    '取り消した回答は除外。形式を混ぜた正答率は出さず、新出語は初回導入で数えます。'
  ],
  lookupWordsUpdated: [
    '已更新生词本和所选出处。',
    'Updated the word list and selected source.',
    '単語帳と選択した出典を更新しました。'
  ],
  lookupRestored: ['原形查询：{forms}', 'Dictionary form: {forms}', '辞書形で検索：{forms}'],
  lookupAnalysisUnavailable: [
    '暂时不能分析原形，已按原文查询。',
    'Word analysis is unavailable; searching the original text.',
    '原形を解析できないため、原文で検索しています。'
  ],
  lookupEnglishNeedsUpdate: [
    '当前词典包尚无英文索引，请到词典页更新。',
    'This pack needs an update for English search.',
    '英語検索には辞書の更新が必要です。'
  ],
  lookupRecordEncounter: ['记录这次遇见', 'Record this encounter', '今回の出会いを記録'],
  lookupChooseWord: ['选择要查询的词', 'Choose a word to look up', '調べる単語を選択'],
  lookupAnalyzing: ['正在识别词语…', 'Identifying words…', '単語を解析中…'],
  lookupSearching: ['正在查词…', 'Looking up…', '検索中…'],
  lookupNoDictionary: [
    '尚无可用词典，请先下载 JMdict 或导入词典。',
    'Download JMdict or import a dictionary to begin.',
    'JMdict をダウンロードするか辞書をインポートしてください。'
  ],
  noteCardTooLong: [
    '所选文字超过 100,000 字，请减少内容后保存。',
    'Selected text exceeds 100,000 characters. Reduce it before saving.',
    '選択内容が 100,000 文字を超えています。減らしてから保存してください。'
  ],
  noteCardSave: ['存到笔记', 'Save to note', 'ノートに保存'],
  noteCardTitle: ['保存到笔记', 'Save to note', 'ノートに保存'],
  noteCardDestination: ['笔记目标', 'Note destination', '保存先のノート'],
  noteCardNew: ['新建笔记', 'Create a note', '新規ノート'],
  noteCardAppend: ['追加到《{title}》末尾', 'Append to “{title}”', '「{title}」の末尾に追加'],
  noteCardSelect: ['选择第 {count} 段', 'Select section {count}', '段落 {count} を選択'],
  noteCardSection: ['第 {count} 段文字', 'Section {count}', '段落 {count}'],
  noteCardEditing: [
    '《{title}》正在笔记页编辑，先切到别的笔记再保存。',
    '“{title}” is open in the editor. Leave that note before appending.',
    '「{title}」は編集中です。別のノートに切り替えてから保存してください。'
  ],
  noteCardChanged: [
    '这篇笔记刚被修改过，请重新确认。',
    'This note has changed. Review it again before saving.',
    'ノートが変更されました。再確認してください。'
  ],
  noteCardReload: [
    '重新读取目标，再确认保存',
    'Reload destination for confirmation',
    '保存先を再読み込みして確認'
  ],
  noteCardFailed: [
    '笔记未能确认保存。草稿已保留，可重试或不保存。',
    'Could not confirm the save. Your draft is kept; retry or discard it.',
    '保存を確認できませんでした。下書きを保持しています。再試行または破棄できます。'
  ],
  noteCardLoading: ['正在读取目标笔记…', 'Reading destination note…', '保存先を読み込み中…'],
  noteCardSource: ['出处：', 'Source: ', '出典：'],
  noteCardProvenance: [
    'AI 生成 · {model} · {date}',
    'AI generated · {model} · {date}',
    'AI 生成 · {model} · {date}'
  ],
  noteCardSaved: [
    '已保存到笔记《{title}》',
    'Saved to note “{title}”',
    'ノート「{title}」に保存しました'
  ],
  noteCardNewSummary: [
    '将新建笔记《{title}》，包含 {count} 段',
    'Create “{title}” with {count} sections',
    '「{title}」を新規作成（{count} 段落）'
  ],
  noteCardAppendSummary: [
    '将给《{title}》末尾追加 {count} 段',
    'Append {count} sections to “{title}”',
    '「{title}」の末尾に {count} 段落を追加'
  ],
  assistantConsulted: ['查了：{sources}', 'Consulted: {sources}', '参照：{sources}'],
  assistantConsultedDictionary: ['词典', 'Dictionary', '辞書'],
  assistantConsultedAnalysis: ['日语分析', 'Japanese analysis', '日本語解析'],
  assistantConsultedReview: ['复习概况', 'Review progress', '復習の状況'],
  assistantConsultedExcerpts: ['摘录', 'Excerpts', '抜き書き'],
  assistantConsultedLibrary: ['资料库', 'Library', '資料庫'],
  assistantConsultedPage: ['PDF 页面', 'PDF page', 'PDF ページ'],
  assistantProposalAwaiting: ['等待确认', 'Awaiting confirmation', '確認待ち'],
  assistantProposalUnknown: ['结果未核实', 'Result unverified', '結果未確認'],
  assistantProposalPartiallyUndone: ['部分撤回', 'Partially undone', '一部取り消し済み'],
  assistantToolLimit: [
    '本轮读取或提案已达 12 次上限。',
    'This turn reached the limit of 12 tool calls.',
    'このターンはツールの上限（12 回）に達しました。'
  ],
  assistantIncomplete: [
    '回答未完整：服务提前结束，已保留收到的内容。',
    'The reply is incomplete: the service ended early. The received text is kept.',
    '回答は途中で終了しました。受け取った内容は残しています。'
  ],
  exampleSaveHeading: [
    '保存例句到「{word}」',
    'Save examples to “{word}”',
    '「{word}」に例文を保存'
  ],
  exampleSaveCandidates: ['存为例句', 'Save examples', '例文として保存'],
  exampleResolveBeforeRegenerate: [
    '先保存或取消确认卡片，再重新生成。',
    'Save or discard the confirmation cards before regenerating.',
    '確認カードを保存するか閉じてから再生成してください。'
  ],
  exampleChangeTarget: ['换一个生词', 'Choose a word', '単語を選ぶ'],
  exampleTargetSearch: [
    '搜索生词本或 JMdict',
    'Search saved words or JMdict',
    '単語帳または JMdict を検索'
  ],
  exampleTargetHint: [
    '只选择例句所属的词；选择本身不会保存。',
    'Choose the word these examples belong to. Choosing does not save anything.',
    '例文の保存先の単語を選びます。選ぶだけでは保存しません。'
  ],
  exampleChooseWord: ['请选择一个词', 'Choose a word', '単語を選んでください'],
  exampleMustChoose: [
    '先选择例句所属的生词或词典词条。',
    'Choose a saved word or dictionary entry first.',
    '保存先の単語または辞書の見出し語を選んでください。'
  ],
  exampleSelect: ['选择第 {number} 条例句', 'Select example {number}', '例文 {number} を選択'],
  exampleJapanese: [
    '例句 {number} · 日文',
    'Example {number} · Japanese',
    '例文 {number} · 日本語'
  ],
  exampleReading: ['读音', 'Reading', '読み'],
  exampleChinese: ['中文', 'Chinese', '中国語'],
  exampleKeepReading: [
    '保留第 {number} 条的读音',
    'Keep reading for example {number}',
    '例文 {number} の読みを保存'
  ],
  exampleKeepChinese: [
    '保留第 {number} 条的中文',
    'Keep Chinese for example {number}',
    '例文 {number} の中国語を保存'
  ],
  exampleExisting: ['已存在', 'Already exists', '保存済み'],
  exampleAlsoSaveWord: [
    '同时把「{word}」加入生词本',
    'Also add “{word}” to saved words',
    '「{word}」を単語帳にも追加'
  ],
  exampleSummary: [
    '将给「{word}」新增 {count} 条例句',
    'Add {count} examples to “{word}”',
    '「{word}」に例文を {count} 件追加'
  ],
  exampleSaveSelected: ['保存所选', 'Save selected', '選択内容を保存'],
  exampleSaving: ['保存中…', 'Saving…', '保存中…'],
  exampleRetrySave: ['重试保存', 'Retry save', '保存を再試行'],
  exampleDiscard: ['不保存', 'Discard', '保存しない'],
  // 0118: change cards and the setting that runs changes without asking.
  changeTitleAddWords: ['加入生词本', 'Add to word list', '単語帳に追加'],
  changeTitleRemoveWords: ['移出生词本', 'Remove from word list', '単語帳から外す'],
  changeTitleEditNote: ['修改笔记《{title}》', 'Edit note “{title}”', 'ノート「{title}」を修正'],
  changeTitleTrashNotes: ['笔记移入回收站', 'Move notes to the trash', 'ノートをごみ箱へ移動'],
  changeTitleDeleteExamples: [
    '删除例句（删除后不能撤回）',
    'Delete examples (cannot be undone)',
    '例文を削除（元に戻せません）'
  ],
  changeAuto: [
    '按你的设置直接执行，可以撤回',
    'Ran directly as your setting allows; you can undo it',
    '設定に従って直接実行しました。取り消せます'
  ],
  changeLoading: ['正在读取…', 'Loading…', '読み込み中…'],
  changeConfirm: ['确认执行', 'Confirm', '実行する'],
  changeRunning: ['正在执行…', 'Running…', '実行中…'],
  changeRetry: ['重试', 'Retry', '再試行'],
  changeDone: ['已完成', 'Done', '完了しました'],
  changePartial: ['部分完成', 'Partially completed', '一部完了'],
  changeUndo: ['撤回', 'Undo', '取り消す'],
  changeUndoing: ['正在撤回…', 'Undoing…', '取り消し中…'],
  changeUndone: ['已撤回', 'Undone', '取り消しました'],
  changeBefore: ['改前', 'Before', '変更前'],
  changeAfter: ['改后', 'After', '変更後'],
  changeNewTitle: ['标题改为「{title}」', 'Title becomes “{title}”', 'タイトルを「{title}」に変更'],
  changeView: ['查看', 'View', '表示'],
  changeProblemAlreadySaved: ['已在生词本', 'Already in the list', '単語帳にあります'],
  changeProblemNotSaved: ['不在生词本', 'Not in the list', '単語帳にありません'],
  changeProblemNotFound: ['找不到', 'Not found', '見つかりません'],
  changeProblemInTrash: ['已在回收站', 'Already in the trash', 'ごみ箱にあります'],
  changeProblemNotInDictionary: [
    '词典里没有，按原样加入',
    'Not in the dictionary; added as written',
    '辞書にないため、そのまま追加'
  ],
  changeErrorNothing: [
    '没有可以执行的项目。',
    'Nothing here can be done.',
    '実行できる項目がありません。'
  ],
  changeErrorRich: [
    '这篇笔记含有图片、笔记链接或出处，整体改写会丢掉它们，所以不能执行。可以让助手改用“追加到笔记”。',
    'This note has images, note links or sources, which a rewrite would lose, so it cannot run. Ask the assistant to append instead.',
    'このノートには画像・ノートリンク・出典があり、書き換えると失われるため実行できません。追記にするよう助手に頼んでください。'
  ],
  changeErrorReadOnly: [
    '这篇笔记的格式不能在这里修改。',
    'This note cannot be edited here.',
    'このノートはここでは編集できません。'
  ],
  changeErrorMissing: ['找不到这篇笔记。', 'The note was not found.', 'ノートが見つかりません。'],
  changeErrorEditing: [
    '这篇笔记正在编辑。离开笔记页后再执行。',
    'The note is open in the editor. Leave the notes page, then try again.',
    'ノートを編集中です。ノートページを離れてから実行してください。'
  ],
  changeErrorConflict: [
    '笔记在助手读取后又被改过，没有执行。请让助手重新读取后再提。',
    'The note changed after the assistant read it, so nothing was changed. Ask the assistant to read it again.',
    '助手が読んだ後にノートが変更されたため、実行しませんでした。読み直すよう助手に頼んでください。'
  ],
  changeErrorTooLong: ['内容太长。', 'The text is too long.', '内容が長すぎます。'],
  changeErrorUndoChanged: [
    '笔记之后又被改过，不能撤回。',
    'The note changed since, so it cannot be undone.',
    'その後ノートが変更されたため、取り消せません。'
  ],
  changeErrorUndo: [
    '撤回失败，原内容仍然保留。',
    'Could not undo. The original content remains.',
    '取り消しに失敗し、元の内容が残っています。'
  ],
  changeErrorNotRecorded: [
    '对话未能先保存，所以没有执行。可以重试。',
    'The conversation could not be saved first, so nothing was changed. You can retry.',
    '会話を先に保存できなかったため、実行しませんでした。再試行できます。'
  ],
  changeErrorFailed: [
    '执行失败，可以重试。',
    'Something failed; you can retry.',
    '実行に失敗しました。再試行できます。'
  ],
  aiAutoApplyTitle: [
    '助手可以直接执行能撤回的操作',
    'Let the assistant run changes that can be undone',
    '取り消せる操作は助手が直接実行'
  ],
  aiAutoApplyDescription: [
    '打开后，助手提出的保存例句、新建或修改笔记、加入或移出生词本、笔记移入回收站会直接执行，卡片上可以撤回。删除例句仍然要你确认；永久删除助手做不到。',
    'When on, saving examples, creating or editing notes, adding or removing saved words and moving notes to the trash run directly, with Undo on the card. Deleting examples still asks; the assistant can never delete permanently.',
    'オンにすると、例文の保存、ノートの作成・修正、単語帳への追加・削除、ノートのごみ箱移動を直接実行し、カードで取り消せます。例文の削除は引き続き確認します。完全な削除は助手にはできません。'
  ],
  exampleDiscarded: ['未保存', 'Not saved', '保存しませんでした'],
  exampleSaved: [
    '已保存 {count} 条例句到「{word}」',
    'Saved {count} examples to “{word}”',
    '「{word}」に例文を {count} 件保存しました'
  ],
  exampleSkipped: [
    '跳过 {count} 条已有例句',
    'Skipped {count} existing examples',
    '保存済みの例文 {count} 件をスキップしました'
  ],
  exampleView: ['查看', 'View', '表示'],
  exampleTargetMissing: [
    '目标词条已不可用，请重新选择。',
    'The target word is unavailable. Choose it again.',
    '保存先の単語が利用できません。選び直してください。'
  ],
  exampleInvalid: [
    '请检查所选内容，日文不能为空。',
    'Check the selection. Japanese text is required.',
    '選択内容を確認してください。日本語の文は必須です。'
  ],
  exampleDatabaseUnavailable: [
    '本机数据库暂不可用，选择和修改都已保留。',
    'The local database is unavailable. Your selections and edits are kept.',
    'データベースを利用できません。選択と編集内容は保持されています。'
  ],
  exampleSaveFailed: [
    '保存失败，选择和修改都已保留，可以重试。',
    'Saving failed. Your selections and edits are kept; retry when ready.',
    '保存できませんでした。選択と編集内容を保持しているので再試行できます。'
  ],
  exampleRequestConflict: [
    '这次保存的内容已处理，请查看目标词条。',
    'This save was already processed with different content. Check the target word.',
    'この保存は別の内容で処理済みです。保存先の単語を確認してください。'
  ],
  exampleRetryHint: [
    '重试会保留这次选择，不会重复保存。',
    'Retry keeps this selection and will not save a second copy.',
    '再試行では今回の選択を使い、重複して保存しません。'
  ],
  examplePendingCount: [
    '待确认保存：{count}',
    '{count} saves awaiting confirmation',
    '保存の確認待ち：{count} 件'
  ],
  wordExamples: ['例句', 'Examples', '例文'],
  wordExampleUser: ['手动添加', 'Added manually', '手動で追加'],
  wordExamplesEmpty: ['还没有保存例句。', 'No saved examples yet.', '保存した例文はありません。'],
  wordExampleAi: ['AI 生成 · {model}', 'AI generated · {model}', 'AI 生成 · {model}'],
  wordExampleEdited: ['用户改过', 'Edited by you', 'ユーザーが編集'],
  wordExampleDelete: ['删除例句', 'Delete example', '例文を削除'],
  wordExampleDeleteTitle: [
    '删除例句「{example}」？',
    'Delete the example “{example}”?',
    '例文「{example}」を削除しますか？'
  ],
  wordExampleDeleteBody: [
    '删除后无法恢复，同步时其他设备上的这条例句也会被删除。',
    'Deleting this example cannot be undone. When you sync, it will also be removed from your other devices.',
    '削除は元に戻せず、同期すると他の端末からもこの例文が削除されます。'
  ],
  wordExampleDeleteFailed: [
    '删除失败，请重试。',
    'Could not delete the example. Try again.',
    '例文を削除できませんでした。再試行してください。'
  ],
  assistantTitle: ['AI 助手', 'AI assistant', 'AI アシスタント'],
  assistantHistoryTransferTitle: [
    '将旧对话发送到新连接？',
    'Send the previous conversation to this connection?',
    'この接続先に過去の会話を送信しますか？'
  ],
  assistantHistoryTransferDescription: [
    '继续时会将已有对话及可用附件发给 {service}。新对话只发送本次问题和随这条问题提交的附件。',
    'Continuing sends the earlier messages and available attachments to {service}. A new chat sends only this question and its attachments.',
    '続けると、過去の会話と利用可能な添付ファイルが {service} に送られます。新しい会話では、今回の質問とその添付ファイルだけが送られます。'
  ],
  assistantHistoryTransferNew: ['开启新对话', 'Start new chat', '新しい会話を始める'],
  assistantHistoryTransferContinue: [
    '继续并带入历史',
    'Continue with history',
    '履歴を含めて続ける'
  ],
  assistantHistoryConnectionChanged: [
    '当前连接已变化。请确认账号或服务后重新发送。',
    'The connection changed. Check the account or service and send again.',
    '接続が変更されました。アカウントまたはサービスを確認して再送信してください。'
  ],
  assistantDisclosure: [
    '你带入的内容、上传的文件、提问，以及助手查询到的资料（生词、笔记、词典、复习概况、摘录、资料库文件名、正在看的 PDF 页文字），会发送给 {service} 生成回答；同一段对话里后面的提问会把前面的文件再发一次。对话和文件只保存在这台电脑上（不同步，保留时间可在设置 → AI 服务里改）。助手修改学习内容前由你逐次确认；如果你在设置里允许，能撤回的操作会直接执行，可以随时撤回。',
    'Your attachments, uploaded files, questions, and data the assistant looks up (saved words, notes, dictionaries, review progress, excerpts, library file names, the text of the PDF page you are reading) are sent to {service}; later questions in the same conversation send the earlier files again. Conversations and files are saved on this computer only (not synced; change how long in Settings → AI services). Changes to your learning content need your confirmation each time; if you allow it in Settings, changes that can be undone run directly and can be undone at any time.',
    '添付内容、アップロードしたファイル、質問、助手が参照したデータ（単語、ノート、辞書、復習の状況、抜き書き、資料庫のファイル名、表示中の PDF ページの文字）を {service} に送信します。同じ会話の後の質問では、前のファイルももう一度送信します。会話とファイルはこのコンピューターにだけ保存されます（同期なし。保存期間は設定 → AI サービスで変更可）。学習内容の変更は毎回確認します。設定で許可すると、取り消せる操作はそのまま実行され、いつでも取り消せます。'
  ],
  assistantAcknowledge: ['知道了', 'Got it', '確認しました'],
  assistantDisclosureAnyService: [
    '你选择的 AI 服务',
    'the AI service you choose',
    '選択した AI サービス'
  ],
  assistantExampleGroup: ['第 {group} 组例句', 'Example group {group}', '例文グループ {group}'],
  assistantGeneratingExamples: ['正在生成例句…', 'Generating examples…', '例文を生成中…'],
  assistantExamplesFailed: [
    '没能拆成单句，保留原文。',
    'Could not separate the examples. Original answer shown.',
    '例文を分割できませんでした。原文を表示します。'
  ],
  assistantContextTrimmed: [
    '仅发送前 2,000 字',
    'Only the first 2,000 characters are sent',
    '先頭 2,000 文字のみ送信'
  ],
  assistantNew: ['新对话', 'New chat', '新しい会話'],
  assistantExplain: ['解释', 'Explain', '解説'],
  assistantAnalyze: ['分析句子', 'Analyze sentence', '文を分析'],
  assistantExamples: ['生成例句', 'Make examples', '例文を作る'],
  assistantWaitForChanges: [
    '助手的修改还在执行，完成后再切换对话。',
    'The assistant is still applying changes. Switch conversations once they finish.',
    '助手の変更を実行中です。終わってから会話を切り替えてください。'
  ],
  assistantWait: [
    '当前回答结束后再发送。',
    'Send after this answer finishes.',
    '回答が終わってから送信してください。'
  ],
  assistantPlaceholder: ['向助手提问…', 'Ask the assistant…', '質問を入力…'],
  assistantInputHint: [
    'Enter 发送 · Shift+Enter 换行',
    'Enter to send · Shift+Enter for a new line',
    'Enter で送信 · Shift+Enter で改行'
  ],
  assistantSend: ['发送', 'Send', '送信'],
  assistantStop: ['停止', 'Stop', '停止'],
  assistantStopped: ['已停止', 'Stopped', '停止しました'],
  assistantThinking: ['正在回答…', 'Answering…', '回答中…'],
  assistantCopy: ['复制', 'Copy', 'コピー'],
  assistantCopied: ['已复制', 'Copied', 'コピーしました'],
  assistantCopyFailed: [
    '复制失败，请选中文字复制。',
    'Could not copy. Select the text to copy it.',
    'コピーできません。文字を選択してコピーしてください。'
  ],
  assistantRegenerate: ['重新生成', 'Regenerate', '再生成'],
  assistantRetry: ['重试', 'Retry', '再試行'],
  assistantCharacters: ['约 {count} 字', 'About {count} characters', '約 {count} 文字'],
  assistantConnect: [
    '先在 设置 → AI 服务 连接。',
    'Connect in Settings → AI services first.',
    '設定 → AI サービスで接続してください。'
  ],
  assistantSettings: ['AI 设置', 'AI settings', 'AI 設定'],
  assistantHistoryTrimmed: [
    '较早的内容不再发送给 AI。',
    'Earlier messages are no longer sent to AI.',
    '古い内容は AI に送信されません。'
  ],
  assistantSelection: ['选中的句子', 'Selected text', '選択した文'],
  assistantWord: ['词条', 'Word', '単語'],
  assistantPage: ['第 {page} 页', 'Page {page}', '{page} ページ'],
  assistantRemoveContext: ['移除带入内容', 'Remove attachment', '添付内容を外す'],
  learning: ['语言学习', 'Language learning', '言語学習'],
  japanese: ['日语', 'Japanese', '日本語'],
  english: ['英语', 'English', '英語'],
  courses: ['课程', 'Courses', 'コース'],
  vocabulary: ['单词', 'Vocabulary', '単語'],
  dictionaryTitle: ['词典', 'Dictionary', '辞書'],
  dictionarySearchPlaceholder: [
    '输入日语词语、活用词或英文释义',
    'Type a Japanese word, inflection or English meaning',
    '日本語・活用形・英語の意味を入力'
  ],
  dictionaryNoResults: ['没有找到这个词。', 'No entries found.', '見つかりませんでした。'],
  dictionaryInvalidQuery: [
    '请输入 1 到 64 个字符。',
    'Enter 1 to 64 characters.',
    '1〜64 文字で入力してください。'
  ],
  dictionaryLookupFailed: [
    '查询没有完成，请重试。',
    'The lookup did not complete. Try again.',
    '検索できませんでした。もう一度お試しください。'
  ],
  dictionaryMore: [
    '只显示前 {count} 条，输入更完整的词可以缩小范围。',
    'Showing the first {count}. Type more of the word to narrow it down.',
    '最初の {count} 件を表示しています。もっと入力すると絞り込めます。'
  ],
  dictionaryPackLine: [
    '基础语言包：JMdict（{date}），{count} 个条目，英文释义。',
    'Base language pack: JMdict ({date}), {count} entries, English meanings.',
    '基本言語パック：JMdict（{date}）、{count} 項目、英語の語義。'
  ],
  jmdictAttribution: [
    '词典数据来自 JMdict（© Electronic Dictionary Research and Development Group），按 CC BY-SA 4.0 许可使用：www.edrdg.org/edrdg/licence.html',
    'Dictionary data: JMdict (© Electronic Dictionary Research and Development Group), used under CC BY-SA 4.0: www.edrdg.org/edrdg/licence.html',
    '辞書データ：JMdict（© Electronic Dictionary Research and Development Group）、CC BY-SA 4.0 に基づき使用：www.edrdg.org/edrdg/licence.html'
  ],
  packInstallTitle: [
    '安装日语基础语言包（JMdict）',
    'Install the Japanese base language pack (JMdict)',
    '日本語の基本言語パック（JMdict）をインストール'
  ],
  packInstallDescription: [
    '从 JMdict 官方网站（edrdg.org）下载约 10 MB 的词典数据，在这台电脑上转换为查词用的文件（约 80 MB，需要十几秒）。包含约 22 万个条目的词形、读音、词性和英文释义，没有中文释义。只下载这一份公开文件，不会发送你的任何信息。',
    'Downloads about 10 MB of dictionary data from the official JMdict site (edrdg.org) and converts it on this computer into a lookup file (about 80 MB, takes a few seconds). It has written forms, readings, parts of speech and English meanings for about 220,000 entries, without Chinese meanings. Only this public file is downloaded; nothing about you is sent.',
    'JMdict の公式サイト（edrdg.org）から約 10 MB の辞書データをダウンロードし、このコンピューターで検索用ファイル（約 80 MB、十数秒）に変換します。約 22 万項目の表記・読み・品詞・英語の語義を含み、中国語の語義はありません。この公開ファイルのみをダウンロードし、あなたの情報は送信しません。'
  ],
  packInstall: ['下载并安装', 'Download and install', 'ダウンロードしてインストール'],
  packRetry: ['重试', 'Try again', '再試行'],
  packUpdate: ['检查更新', 'Check for updates', '更新を確認'],
  packUpToDate: ['已是最新版本。', 'Already up to date.', '最新の状態です。'],
  packUpdated: ['已更新。', 'Updated.', '更新しました。'],
  packNeedsDatabase: [
    '本机数据库暂时不可用，暂时不能安装。',
    'The local database is unavailable, so the pack cannot be installed now.',
    'ローカルデータベースを利用できないため、今はインストールできません。'
  ],
  packDownloading: [
    '正在下载… {done} / {total} MB',
    'Downloading… {done} / {total} MB',
    'ダウンロード中… {done} / {total} MB'
  ],
  packBuilding: [
    '正在转换… 已处理 {count} 个条目',
    'Converting… {count} entries done',
    '変換中… {count} 項目を処理済み'
  ],
  packActivating: ['正在启用…', 'Switching over…', '切り替え中…'],
  packError_network: [
    '下载失败。请检查网络后重试。',
    'The download failed. Check the network and try again.',
    'ダウンロードに失敗しました。ネットワークを確認して再試行してください。'
  ],
  packError_too_large: [
    '下载的文件大小异常，已停止。',
    'The download was unexpectedly large and was stopped.',
    'ダウンロードしたファイルのサイズが異常なため中止しました。'
  ],
  packError_invalid_source: [
    '下载的文件不是完整的 JMdict 数据，已停止，原来的词典不受影响。',
    'The downloaded file is not complete JMdict data. Nothing was changed.',
    'ダウンロードしたファイルは完全な JMdict データではありません。既存の辞書は変更していません。'
  ],
  packError_storage: [
    '保存词典文件时出错。请检查磁盘空间后重试。',
    'The dictionary file could not be saved. Check free disk space and try again.',
    '辞書ファイルを保存できませんでした。空き容量を確認して再試行してください。'
  ],
  packError_interrupted: [
    '安装被中断，请重试。',
    'The installation was interrupted. Try again.',
    'インストールが中断されました。再試行してください。'
  ],
  dictionaryNoBaseResults: [
    '基础语言包里没有这个词，下面是导入词典的结果。',
    'Not in the base language pack; results from your dictionaries are below.',
    '基本言語パックにはありません。インポートした辞書の結果は下にあります。'
  ],
  dictionaryReadProblem: [
    '这本词典的部分内容读取失败，可能文件还没从网盘下载完整。',
    'Part of this dictionary could not be read; the cloud drive may not have finished downloading it.',
    'この辞書の一部を読み込めませんでした。クラウドドライブのダウンロードが終わっていない可能性があります。'
  ],
  myDictionaries: ['我的词典', 'My dictionaries', 'マイ辞書'],
  importDictionary: ['导入 MDX 词典', 'Import an MDX dictionary', 'MDX 辞書をインポート'],
  importDictionaryHint: [
    '选择一本 MDX 词典（例如日汉词典）。同一文件夹里的 MDD（图片、声音）和 CSS（样式）会列出来让你确认。词典会复制到资料库中，网盘会把它带到你的其他电脑。',
    'Choose an MDX dictionary (for example Japanese–Chinese). MDD (images, sound) and CSS (style) files in the same folder are listed for you to confirm. The dictionary is copied into the library, so your cloud drive brings it to your other computers.',
    'MDX 辞書（日中辞書など）を選びます。同じフォルダーの MDD（画像・音声）と CSS（スタイル）は確認用に表示されます。辞書はライブラリにコピーされ、クラウドドライブがほかのコンピューターに届けます。'
  ],
  dictionaryNotHere: [
    '这台电脑上还没有全部文件（网盘可能还在同步）',
    'not all files are on this computer yet (the cloud drive may still be syncing)',
    'このコンピューターにはまだすべてのファイルがありません（同期中の可能性）'
  ],
  dictionaryEntries: ['{count} 个词条', '{count} entries', '{count} 項目'],
  dictionaryCompanions: [
    '同一文件夹里可能属于它的文件：',
    'Files in the same folder that may belong to it:',
    '同じフォルダーにある関連しそうなファイル：'
  ],
  dictionaryCompanionUnusable: [
    '无法读取，不能导入',
    'unreadable, cannot be imported',
    '読み込めないためインポートできません'
  ],
  dictionaryNoCompanions: [
    '同一文件夹里没有找到 MDD 或 CSS 文件。',
    'No MDD or CSS files were found in the same folder.',
    '同じフォルダーに MDD や CSS ファイルはありません。'
  ],
  dictionaryCopyHint: [
    '确认后会复制这些文件，原文件不会被移动或修改。',
    'The files are copied; the originals are not moved or changed.',
    'ファイルはコピーされます。元のファイルは移動・変更されません。'
  ],
  dictionaryConfirmImport: ['导入', 'Import', 'インポート'],
  dictionaryImporting: ['正在导入…', 'Importing…', 'インポート中…'],
  cancel: ['取消', 'Cancel', 'キャンセル'],
  dictionaryImported: [
    '已导入《{title}》。',
    'Imported “{title}”.',
    '「{title}」をインポートしました。'
  ],
  dictionaryImport_database_unavailable: [
    '本机数据库暂时不可用，不能导入。',
    'The local database is unavailable, so nothing can be imported.',
    'ローカルデータベースを利用できないため、インポートできません。'
  ],
  dictionaryImport_no_library: [
    '请先选择资料库，词典会保存在那里。',
    'Choose a library first. Dictionaries are stored there.',
    '先にライブラリを選んでください。辞書はそこに保存されます。'
  ],
  dictionaryImport_not_mdx: [
    '这不是 MDX 词典文件。',
    'This is not an MDX dictionary file.',
    'これは MDX 辞書ファイルではありません。'
  ],
  dictionaryImport_protected: [
    '这本词典加了注册码保护，不能导入。',
    'This dictionary is protected by a registration code and cannot be imported.',
    'この辞書は登録コードで保護されているため、インポートできません。'
  ],
  dictionaryImport_unsupported: [
    '这本词典的版本或文字编码暂不支持。',
    'This dictionary’s version or text encoding is not supported yet.',
    'この辞書のバージョンまたは文字コードにはまだ対応していません。'
  ],
  dictionaryImport_unreadable: [
    '词典文件无法读取，可能已损坏或不完整。',
    'The dictionary file cannot be read; it may be damaged or incomplete.',
    '辞書ファイルを読み込めません。破損しているか不完全な可能性があります。'
  ],
  dictionaryImport_duplicate: [
    '这本词典已经导入过了。',
    'This dictionary has already been imported.',
    'この辞書はすでにインポートされています。'
  ],
  dictionaryImport_expired: [
    '这次选择已经失效，请重新选择词典。',
    'This selection has expired. Choose the dictionary again.',
    'この選択は無効になりました。もう一度選んでください。'
  ],
  dictionaryImport_copy_failed: [
    '复制词典文件时出错。请检查磁盘空间后重试。',
    'The dictionary files could not be copied. Check free disk space and try again.',
    '辞書ファイルをコピーできませんでした。空き容量を確認して再試行してください。'
  ],
  dictionaryImport_in_trash: [
    '这本词典在回收站里，可以在下方的回收站中恢复。',
    'This dictionary is in the recycle bin; you can restore it there below.',
    'この辞書はごみ箱にあります。下のごみ箱から元に戻せます。'
  ],
  dictionaryImport_too_many: [
    '词典已达 200 本上限（含回收站）。请先永久删除不用的词典。',
    'You have reached the limit of 200 dictionaries (recycle bin included). Permanently delete ones you no longer use first.',
    '辞書は 200 冊（ごみ箱を含む）が上限です。使わない辞書を先に完全に削除してください。'
  ],
  dictionaryUse: ['查词时使用《{title}》', 'Use “{title}” in lookups', '「{title}」を検索に使う'],
  dictionaryNotUsed: ['不查', 'Not used', '使わない'],
  dictionaryMoveUp: ['上移《{title}》', 'Move “{title}” up', '「{title}」を上へ'],
  dictionaryMoveDown: ['下移《{title}》', 'Move “{title}” down', '「{title}」を下へ'],
  dictionaryRename: ['改名', 'Rename', '名前を変更'],
  dictionaryNameSave: ['保存名称', 'Save name', '名前を保存'],
  dictionaryTrash: ['移到回收站', 'Move to recycle bin', 'ごみ箱へ移動'],
  dictionaryOrderHint: [
    '查词结果按这个顺序显示，排在 JMdict 之后；不勾选的词典不参与查词。',
    'Lookup results follow this order, after JMdict. Unchecked dictionaries are not looked up.',
    '検索結果はこの順で JMdict の後に表示されます。チェックを外した辞書は検索しません。'
  ],
  dictionaryBin: ['回收站（{count}）', 'Recycle bin ({count})', 'ごみ箱（{count}）'],
  dictionaryBinHint: [
    '回收站里的词典不参与查词，文件仍然保留，可以随时恢复。回收站不会自动清空。',
    'Dictionaries in the recycle bin are not looked up. Their files are kept and they can be restored at any time. The bin is never emptied automatically.',
    'ごみ箱の辞書は検索に使われません。ファイルは残っており、いつでも元に戻せます。ごみ箱が自動で空になることはありません。'
  ],
  dictionaryTrashedOn: ['{date} 移入', 'moved here {date}', '{date} に移動'],
  dictionaryRestore: ['恢复', 'Restore', '元に戻す'],
  dictionaryPurge: ['永久删除', 'Delete permanently', '完全に削除'],
  dictionaryPurgeTitle: [
    '永久删除《{title}》？',
    'Permanently delete “{title}”?',
    '「{title}」を完全に削除しますか？'
  ],
  dictionaryPurgeBody: [
    '会删除这本词典，以及它在资料库里的文件（约 {size} MB；其他词典也在用的文件会保留）。网盘同步后，其他电脑上也会删除。删除后不能恢复。',
    'This deletes the dictionary and its files in the library (about {size} MB; files another dictionary also uses are kept). After your cloud drive syncs, it is deleted on your other computers too. This cannot be undone.',
    'この辞書と、ライブラリ内のファイル（約 {size} MB。ほかの辞書も使うファイルは残ります）を削除します。クラウドドライブの同期後はほかのコンピューターからも削除されます。元に戻せません。'
  ],
  dictionaryPurged: [
    '已永久删除《{title}》。',
    'Permanently deleted “{title}”.',
    '「{title}」を完全に削除しました。'
  ],
  dictionaryPurgedKept: [
    '已永久删除《{title}》，但有 {count} 个文件暂时没能删除（可能正被其他程序占用），应用会在下次启动时再试。',
    'Permanently deleted “{title}”, but {count} file(s) could not be removed now (another program may be using them). The app tries again at the next start.',
    '「{title}」を完全に削除しましたが、{count} 個のファイルは今は削除できませんでした（ほかのプログラムが使用中の可能性）。次回起動時にもう一度試します。'
  ],
  dictionaryAction_failed: [
    '操作没有完成，请重试。',
    'That did not work. Please try again.',
    '操作を完了できませんでした。もう一度お試しください。'
  ],
  dictionaryAction_not_found: [
    '这本词典已经不在了（可能已在另一台电脑上删除）。',
    'This dictionary no longer exists (it may have been deleted on another computer).',
    'この辞書はもうありません（ほかのコンピューターで削除された可能性があります）。'
  ],
  dictionaryAction_in_trash: [
    '这本词典在回收站里，请先恢复。',
    'This dictionary is in the recycle bin. Restore it first.',
    'この辞書はごみ箱にあります。先に元に戻してください。'
  ],
  dictionaryAction_not_in_trash: [
    '只能永久删除回收站里的词典。',
    'Only dictionaries in the recycle bin can be permanently deleted.',
    'ごみ箱にある辞書だけを完全に削除できます。'
  ],
  dictionaryStyle: ['《{title}》的样式', 'Style of “{title}”', '「{title}」のスタイル'],
  dictionaryStyleTitle: ['样式：{title}', 'Style: {title}', 'スタイル：{title}'],
  dictionaryStyleLimits: [
    '只影响这本词典的词条显示。调整只能改到词典没有单独写死的地方；词典对某些部分写死的字体或颜色可能不变。深色显示是把颜色反转，颜色会有偏差。',
    'Only changes how this dictionary’s entries look. Adjustments apply where the dictionary does not fix things itself; fonts or colours it sets on particular parts may stay. Dark display inverts colours, so they shift somewhat.',
    'この辞書の項目の表示だけを変えます。調整は辞書が個別に固定していない部分にだけ効き、特定部分のフォントや色は変わらないことがあります。ダーク表示は色の反転なので、色合いが多少変わります。'
  ],
  dictionaryStyleMode: ['显示方式', 'Display', '表示方法'],
  dictionaryStyleOriginal: ['原样', 'Original', 'オリジナル'],
  dictionaryStyleOriginalHint: [
    '只用词典自带的样式，白底。',
    'The dictionary’s own style on a white page.',
    '辞書付属のスタイルのみ、白い背景。'
  ],
  dictionaryStyleAdjusted: ['调整', 'Adjusted', '調整'],
  dictionaryStyleAdjustedHint: [
    '在词典样式上调整字体、字号、行距、宽度、段距、图片和配色。',
    'Font, size, line height, width, spacing, images and colours on top of the dictionary’s style.',
    '辞書のスタイルにフォント、サイズ、行間、幅、段落間隔、画像、配色の調整を加えます。'
  ],
  dictionaryStyleCustom: ['自定义', 'Custom', 'カスタム'],
  dictionaryStyleCustomHint: [
    '在调整之上再加你自己的 CSS，也可以不加载词典自带的样式。',
    'Your own CSS on top of the adjustments; the dictionary’s style can be left out.',
    '調整に加えて自分の CSS を使います。辞書付属のスタイルを読み込まないこともできます。'
  ],
  dictionaryStyleAdjust: ['调整', 'Adjustments', '調整'],
  dictionaryStyleUnchanged: ['不改', 'As is', '変更しない'],
  dictionaryStyleFont: ['字体', 'Font', 'フォント'],
  dictionaryStyleFontDictionary: ['词典原样', 'As in the dictionary', '辞書のまま'],
  dictionaryStyleFontSans: ['无衬线（黑体）', 'Sans-serif', 'ゴシック体'],
  dictionaryStyleFontSerif: ['衬线（宋体、明朝）', 'Serif', '明朝体'],
  dictionaryStyleScale: ['字号（整体缩放）', 'Size (whole entry)', 'サイズ（全体の拡大縮小）'],
  dictionaryStyleLineHeight: ['行距', 'Line height', '行間'],
  dictionaryStyleWidth: ['内容最大宽度', 'Maximum width', '最大幅'],
  dictionaryStyleSpacing: ['段落间距', 'Paragraph spacing', '段落の間隔'],
  dictionaryStyleImages: ['图片最大高度', 'Maximum image height', '画像の最大高さ'],
  dictionaryStyleColors: ['配色', 'Colours', '配色'],
  dictionaryStyleColorsLight: ['白底', 'White page', '白い背景'],
  dictionaryStyleColorsTheme: [
    '跟随应用主题（深色时反转颜色）',
    'Follow the app theme (inverted in dark mode)',
    'アプリのテーマに合わせる（ダークでは色を反転）'
  ],
  dictionaryStyleCss: ['自定义 CSS', 'Custom CSS', 'カスタム CSS'],
  dictionaryStyleImportCss: ['从文件导入', 'Import from file', 'ファイルから読み込む'],
  dictionaryStyleCssSize: [
    '{used} KB / 最多 {limit} KB。CSS 里的外部网址不会被加载。',
    '{used} KB of {limit} KB. Web addresses in the CSS are not loaded.',
    '{used} KB / 最大 {limit} KB。CSS 内の外部アドレスは読み込まれません。'
  ],
  dictionaryStyleReplace: [
    '不加载词典自带的样式（只用上面的 CSS）',
    'Do not load the dictionary’s own style (use only the CSS above)',
    '辞書付属のスタイルを読み込まない（上の CSS だけを使う）'
  ],
  dictionaryStylePreview: ['预览', 'Preview', 'プレビュー'],
  dictionaryStylePreviewPlaceholder: [
    '输入一个词预览；留空显示词典的第一个词条',
    'Type a word to preview; empty shows the first entry',
    '単語を入力してプレビュー。空なら最初の項目'
  ],
  dictionaryStylePreviewEmpty: [
    '没有可预览的词条（词典文件可能还不在这台电脑上）。',
    'No entry to preview (the dictionary files may not be on this computer yet).',
    'プレビューできる項目がありません（辞書ファイルがまだこのコンピューターにない可能性があります）。'
  ],
  dictionaryStyleSave: ['保存', 'Save', '保存'],
  dictionaryStyleDefault: ['恢复默认', 'Reset to default', '既定に戻す'],
  dictionaryStyleVersions: ['较早的版本', 'Earlier versions', '以前の版'],
  dictionaryStyleSaved: ['样式已保存。', 'Style saved.', 'スタイルを保存しました。'],
  dictionaryStyleSaveFailed: [
    '样式没有保存，请重试。',
    'The style was not saved. Please try again.',
    'スタイルを保存できませんでした。もう一度お試しください。'
  ],
  dictionaryStyleLoadFailed: [
    '读取样式失败，请关闭后重试。',
    'The style could not be read. Close and try again.',
    'スタイルを読み込めませんでした。閉じてからもう一度お試しください。'
  ],
  dictionaryStyleVersionLoaded: [
    '已载入较早的版本，保存后才会生效。',
    'Earlier version loaded. Save to use it.',
    '以前の版を読み込みました。保存すると反映されます。'
  ],
  dictionaryStyleCssImported: [
    '已载入 {name}，保存后才会生效。',
    'Loaded {name}. Save to use it.',
    '{name} を読み込みました。保存すると反映されます。'
  ],
  dictionaryStyleCssTooLarge: [
    'CSS 文件超过 64 KB，不能导入。',
    'The CSS file is larger than 64 KB and cannot be imported.',
    'CSS ファイルが 64 KB を超えているため読み込めません。'
  ],
  dictionaryStyleCssUnreadable: [
    '这个 CSS 文件读不了（需要 UTF-8 文本）。',
    'This CSS file cannot be read (UTF-8 text is required).',
    'この CSS ファイルは読み込めません（UTF-8 テキストが必要です）。'
  ],
  dictionaryStyleConflict: [
    '这本词典的样式在你编辑期间被别处改过了（例如另一台电脑同步过来）。可以载入最新的样式（放弃这次修改），或仍然保存（覆盖它；被覆盖的版本仍在"较早的版本"里）。',
    'This dictionary’s style was changed elsewhere while you were editing (for example synced from another computer). Load the latest (discarding your changes) or save anyway (replacing it; the replaced one stays under “Earlier versions”).',
    '編集中にこの辞書のスタイルがほかで変更されました（ほかのコンピューターからの同期など）。最新を読み込む（今回の変更は破棄）か、上書き保存できます（上書きされた版は「以前の版」に残ります）。'
  ],
  dictionaryStyleConflictReload: ['载入最新', 'Load latest', '最新を読み込む'],
  dictionaryStyleConflictOverwrite: ['仍然保存', 'Save anyway', '上書き保存'],
  assistantHistory: ['历史', 'History', '履歴'],
  assistantHistoryBack: ['返回对话', 'Back to chat', '会話に戻る'],
  assistantHistoryLocal: [
    '对话只保存在这台电脑上，不同步；保留时间在设置 → AI 服务里改。',
    'Conversations are saved on this computer only and not synced; change how long in Settings → AI services.',
    '会話はこのコンピューターにだけ保存され、同期されません。保存期間は設定 → AI サービスで変更できます。'
  ],
  assistantHistoryEmpty: [
    '还没有保存的对话。',
    'No saved conversations yet.',
    '保存された会話はまだありません。'
  ],
  assistantHistoryUnavailable: [
    '对话记录暂时读不出来。',
    'Saved conversations cannot be read right now.',
    '保存された会話を今は読み込めません。'
  ],
  assistantHistoryMessages: ['{count} 条', '{count} messages', '{count} 件'],
  assistantHistoryDelete: ['删除《{title}》', 'Delete “{title}”', '「{title}」を削除'],
  assistantHistoryDeleteTitle: [
    '删除对话《{title}》？',
    'Delete the conversation “{title}”?',
    '会話「{title}」を削除しますか？'
  ],
  assistantHistoryDeleteBody: [
    '将永久删除本机上的这段对话及其附件，不会同步到其他设备。',
    'This permanently deletes the conversation and its attachments on this computer only.',
    'この端末だけで会話と添付ファイルを完全に削除します。'
  ],
  assistantHistoryDeleteAction: ['删除对话', 'Delete conversation', '会話を削除'],
  assistantHistoryDeleteFailed: [
    '对话删除失败，请重试。',
    'Conversation deletion failed. Try again.',
    '会話を削除できませんでした。もう一度お試しください。'
  ],
  assistantHistoryClear: ['清空全部', 'Clear all', 'すべて削除'],
  assistantHistoryClearTitle: [
    '清空全部对话？',
    'Clear all conversations?',
    'すべての会話を削除しますか？'
  ],
  assistantHistoryClearBody: [
    '将删除这台电脑上保存的 {count} 段对话，不能恢复。已存到笔记或例句的内容不受影响。',
    'This deletes the {count} conversations saved on this computer. It cannot be undone. Content saved to notes or examples is not affected.',
    'このコンピューターに保存された {count} 件の会話を削除します。元に戻せません。ノートや例文に保存した内容には影響しません。'
  ],
  assistantHistoryProposals: [
    '这里曾提出 {count} 张保存卡片；历史记录里不能直接确认。需要的话，可以用下面的按钮重新保存（会按现在的内容重新检查），或让助手重新提出。',
    '{count} save card(s) were offered here; they cannot be confirmed from history. To save, use the buttons below (checked again against your current data) or ask the assistant again.',
    'ここで {count} 件の保存カードが提案されました。履歴からは確定できません。保存するには下のボタンを使う（現在の内容で再確認されます）か、助手にもう一度頼んでください。'
  ],
  assistantHistoryRemoved: [
    '为了不超过 1000 段的上限，已删除最旧的 {count} 段对话。',
    'To stay within 1,000 conversations, the oldest {count} were deleted.',
    '1,000 件の上限を超えないよう、最も古い会話 {count} 件を削除しました。'
  ],
  assistantHistoryNotSaved: [
    '这段对话没能保存到本机记录（可能太长或文件不可用），对话本身不受影响。',
    'This conversation could not be saved to local history (it may be too long or the file unavailable); the chat itself is not affected.',
    'この会話はローカル履歴に保存できませんでした（長すぎるか、ファイルが使えない可能性）。会話自体には影響しません。'
  ],
  chatHistoryTitle: ['对话记录', 'Conversation history', '会話の履歴'],
  chatHistoryHint: [
    'AI 助手的对话只保存在这台电脑上，不同步，也不进备份。超过保留时间没有新消息的对话会自动删除；无论选哪项，最多保留 1000 段，超出时先删最旧的。',
    'Assistant conversations are saved on this computer only: not synced and not backed up. Conversations with no new messages for longer than the period are deleted automatically; at most 1,000 are kept, oldest removed first.',
    'AI 助手の会話はこのコンピューターにだけ保存され、同期もバックアップもされません。期間を過ぎて新しいメッセージがない会話は自動で削除されます。どの設定でも最大 1,000 件で、超えると古いものから削除されます。'
  ],
  chatRetention: ['保留时间', 'Keep for', '保存期間'],
  chatRetentionDay: ['1 天', '1 day', '1 日'],
  chatRetentionWeek: ['1 周', '1 week', '1 週間'],
  chatRetentionMonth: ['1 个月', '1 month', '1 か月'],
  chatRetentionHalfYear: ['半年', '6 months', '半年'],
  chatRetentionYear: ['1 年', '1 year', '1 年'],
  chatRetentionForever: ['永久保存', 'Keep for good', '無期限に保存'],
  chatRetentionNotSaved: [
    '保留期限没有保存。',
    'The retention period was not saved.',
    '保存期間を保存できませんでした。'
  ],
  chatRetentionSaved: ['已更改保留时间。', 'Saved.', '保存期間を変更しました。'],
  chatRetentionSavedRemoved: [
    '已更改保留时间，并删除了 {count} 段过期对话。',
    'Saved; {count} expired conversations were deleted.',
    '保存期間を変更し、期限切れの会話 {count} 件を削除しました。'
  ],
  chatRetentionConfirmTitle: ['缩短保留时间？', 'Shorten the period?', '保存期間を短くしますか？'],
  chatRetentionConfirmBody: [
    '按新的保留时间，现在会删除 {count} 段对话，不能恢复。',
    'With the new period, {count} conversations are deleted now. This cannot be undone.',
    '新しい期間では、今 {count} 件の会話が削除されます。元に戻せません。'
  ],
  chatRetentionConfirmApply: ['删除并更改', 'Delete and change', '削除して変更'],
  chatHistoryClear: ['清空全部对话', 'Clear all conversations', 'すべての会話を削除'],
  chatHistoryClearTitle: [
    '清空全部对话？',
    'Clear all conversations?',
    'すべての会話を削除しますか？'
  ],
  chatHistoryClearSettingsBody: [
    '将删除这台电脑上保存的全部助手对话，不能恢复。已存到笔记或例句的内容不受影响。',
    'This deletes all assistant conversations saved on this computer. It cannot be undone. Content saved to notes or examples is not affected.',
    'このコンピューターに保存された助手の会話をすべて削除します。元に戻せません。ノートや例文に保存した内容には影響しません。'
  ],
  chatHistoryCleared: [
    '已清空全部对话。',
    'All conversations were deleted.',
    'すべての会話を削除しました。'
  ],
  chatHistoryUnavailable: [
    '对话记录暂时不可用。',
    'Conversation history is unavailable right now.',
    '会話の履歴は現在利用できません。'
  ],
  folderSettings: ['文件夹', 'Folder', 'フォルダー'],
  folderChoose: ['选择文件夹', 'Choose folder', 'フォルダーを選ぶ'],
  folderNone: ['还没有选择文件夹。', 'No folder chosen yet.', 'フォルダーを選んでください。'],
  folderWaiting: [
    '正在等待另一台电脑的数据。',
    'Waiting for data from another computer.',
    '別のパソコンのデータを待っています。'
  ],
  folderMissing: [
    '找不到资料库。请选择现在的位置。',
    'Library not found. Choose its current location.',
    'ライブラリが見つかりません。現在の場所を選んでください。'
  ],
  folderSwitchLibrary: ['改用别的资料库', 'Use another library', '別のライブラリに切り替える'],
  folderSelect: ['选择', 'Choose', '選択'],
  folderOlder: [
    '这里是旧版本 Lingo Craft 的资料库，这个版本不使用它。请选另一个文件夹，或先把里面的“Lingo Craft”文件夹移到别处。',
    'This library belongs to an older version of Lingo Craft. Choose another folder or move the “Lingo Craft” folder elsewhere first.',
    'ここには旧バージョンの Lingo Craft のライブラリがあります。別のフォルダーを選ぶか、中の「Lingo Craft」フォルダーを先に移動してください。'
  ],
  folderMove: ['移到别处', 'Move elsewhere', '別の場所へ移す'],
  folderMoveTitle: [
    '把资料库移到这里？',
    'Move the library here?',
    'ライブラリをここへ移しますか？'
  ],
  folderMoveSize: [
    '共 {count} 个文件，{size}。程序会重新启动。中途关掉也没关系，下次打开会接着移动。',
    'Files: {count}, {size}. The app restarts. You can close it on the way; the move continues the next time you open it.',
    'ファイルは {count} 件、{size} です。アプリは再起動します。途中で閉じても、次に開いたときに続きから移動します。'
  ],
  folderMoveCopy: [
    '文件会先复制过去并逐个核对，之后才清理旧位置。',
    'Files are copied and checked one by one first. Only then is the old location cleaned up.',
    '先にファイルをコピーして一つずつ確認し、その後で元の場所を片付けます。'
  ],
  folderMoveOnline: [
    '其中 {count} 个文件还不在这台电脑上，会先下载。',
    'Files not on this computer yet, downloaded first: {count}.',
    'このパソコンにまだないファイルが {count} 件あり、先にダウンロードします。'
  ],
  folderMoveLeaves: [
    '资料库会离开 {drive}：别的电脑不再收到新内容，{drive} 里的那一份会被删除，过一段时间就找不回来了。',
    'The library leaves {drive}: other computers get nothing new, and the copy in {drive} is deleted. After some time it cannot be recovered.',
    'ライブラリは {drive} から出ます。ほかのパソコンには新しい内容が届かなくなり、{drive} の中の分は削除され、しばらくすると復元できなくなります。'
  ],
  folderMoveAsks: [
    '{drive} 会问是否移出，请选移出。',
    '{drive} will ask whether to move it out. Choose to move it out.',
    '{drive} の外へ移動してよいか確認されたら、移動するほうを選んでください。'
  ],
  folderMoveSynced: [
    '这个位置会被别的软件同步吗？',
    'Does another app sync this location?',
    'この場所は別のソフトで同期されますか？'
  ],
  folderMoveSyncedYes: ['会', 'Yes', 'はい'],
  folderMoveSyncedYesHint: [
    '旧文件等你确认后再删。',
    'Old files are deleted only after you confirm.',
    '古いファイルは、確認してから削除します。'
  ],
  folderMoveSyncedNo: ['不会', 'No', 'いいえ'],
  folderMoveSyncedNoHint: [
    '核对后自动删除旧文件。',
    'Old files are deleted automatically once checked.',
    '確認が済んだ古いファイルは自動で削除します。'
  ],
  folderMoveGo: ['移动', 'Move', '移動'],
  folderMoveSame: [
    '资料库现在就在这里。',
    'The library is already here.',
    'ライブラリはすでにここにあります。'
  ],
  folderMoveTaken: [
    '这里已经有一个“Lingo Craft”。请选别的文件夹。',
    'There is already a “Lingo Craft” here. Choose another folder.',
    'ここにはすでに「Lingo Craft」があります。別のフォルダーを選んでください。'
  ],
  folderMoveInside: [
    '不能移到资料库自己里面。请选别的文件夹。',
    'The library cannot move into itself. Choose another folder.',
    'ライブラリ自身の中には移せません。別のフォルダーを選んでください。'
  ],
  folderMoveNoRoom: [
    '新位置的空间不够。',
    'There is not enough space at the new location.',
    '移動先の空き容量が足りません。'
  ],
  folderMoveReadOnly: [
    '不能在这里写入文件。请选别的文件夹。',
    'Files cannot be written here. Choose another folder.',
    'ここにはファイルを書き込めません。別のフォルダーを選んでください。'
  ],
  folderMoveUnreadable: [
    '读不到这个位置，请检查后重试。',
    'This location cannot be read. Check it and try again.',
    'この場所を読み取れません。確認してもう一度お試しください。'
  ],
  folderMoveNotHere: [
    '资料库现在没有打开，不能移动。',
    'The library is not open, so it cannot be moved.',
    'ライブラリが開いていないため、移動できません。'
  ],
  folderMoveNotSaved: [
    '有内容没能保存，所以没有移动。',
    'Something could not be saved, so nothing was moved.',
    '保存できない内容があったため、移動しませんでした。'
  ],
  folderMoving: ['正在移动资料库', 'Moving the library', 'ライブラリを移動しています'],
  folderMoveReady: ['正在准备…', 'Preparing…', '準備中…'],
  folderMoveCopied: [
    '已复制并核对 {done} / {of} 个文件',
    'Files copied and checked: {done} / {of}',
    'コピーと確認が済んだファイル：{done} / {of}'
  ],
  folderMoveFetched: [
    '已下载 {done} / {of} 个文件',
    'Files downloaded: {done} / {of}',
    'ダウンロード済みのファイル：{done} / {of}'
  ],
  folderMoveClose: [
    '可以关掉窗口，下次打开会接着移动。',
    'You can close the window. The move continues the next time you open the app.',
    'ウィンドウを閉じても、次に開いたときに続きから移動します。'
  ],
  folderMoveCancel: ['取消移动', 'Cancel the move', '移動をやめる'],
  folderMoveCancelling: ['正在取消…', 'Cancelling…', '取り消しています…'],
  folderMoveAnswer: [
    '{drive} 会问是否移出。在那里选好以后，点“移出了”或“取消了”。',
    '{drive} asks whether to move the library out. Once you have answered there, press “Moved out” or “Cancelled”.',
    '{drive} の外へ移動してよいか確認されます。そこで答えた後、「外へ移動した」か「取り消した」を押してください。'
  ],
  folderMoveOut: ['移出了', 'Moved out', '外へ移動した'],
  folderMoveBack: ['取消了', 'Cancelled', '取り消した'],
  folderMoveWaiting: [
    '正在等 {drive} 完成。',
    'Waiting for {drive} to finish.',
    '{drive} の処理が終わるのを待っています。'
  ],
  folderMoveBoth: [
    '两个位置都有这个资料库。请选要用的那一个，另一个位置里的内容会并进来。',
    'This library is in both places. Choose the one to use; what the other one holds is added to it.',
    'このライブラリは両方の場所にあります。使うほうを選んでください。もう一方の内容は取り込まれます。'
  ],
  folderMoveOne: [
    '资料库现在只在这个位置。请点“用这个”。',
    'The library is only in this place now. Press “Use this one”.',
    'ライブラリは今、この場所だけにあります。「これを使う」を押してください。'
  ],
  folderMoveChanged: ['最后改动 {time}', 'Last changed {time}', '最終更新 {time}'],
  folderMoveUse: ['用这个', 'Use this one', 'これを使う'],
  folderMoveNeither: [
    '找不到资料库，或者有一个位置读不到。请接好硬盘，或等同步软件准备好，再看一次。',
    'The library was not found, or one of the places cannot be read. Connect the disk or wait until your sync app is ready, then look again.',
    'ライブラリが見つからないか、読み取れない場所があります。ディスクを接続するか、同期ソフトの準備ができてから、もう一度確認してください。'
  ],
  folderMoveLook: ['再看一次', 'Look again', 'もう一度確認'],
  folderMoveWithout: [
    '不打开文件夹，先进入程序',
    'Open the app without the folder',
    'フォルダーを開かずにアプリを使う'
  ],
  folderMoveWithoutHint: [
    '先进入程序时，这次不更新文件夹，新内容先存在这台电脑上。',
    'Without the folder, it is not updated this time. New content stays on this computer for now.',
    'フォルダーを開かない場合、今回はフォルダーを更新せず、新しい内容はこのパソコンに保存します。'
  ],
  folderMoved: [
    '资料库已移到 {root}。',
    'The library is now at {root}.',
    'ライブラリは {root} に移りました。'
  ],
  folderMoveKept: [
    '没有移动，资料库还在 {root}。',
    'Nothing was moved. The library is still at {root}.',
    '移動していません。ライブラリは {root} にあります。'
  ],
  folderMoveFileUnreadable: [
    '有文件读不了。',
    'A file could not be read.',
    '読み取れないファイルがありました。'
  ],
  folderMoveBusy: [
    '有文件正被别的程序使用。关掉那个程序再试。',
    'Another app is using a file. Close that app and try again.',
    '別のソフトがファイルを使用しています。そのソフトを閉じてからお試しください。'
  ],
  folderMoveChanging: [
    '移动时文件一直在变。等同步完成后再试。',
    'Files kept changing during the move. Try again when syncing has finished.',
    '移動中にファイルが変わり続けました。同期が終わってからお試しください。'
  ],
  folderMoveFailed: [
    '移动没能完成。',
    'The move could not be completed.',
    '移動を完了できませんでした。'
  ],
  folderMoveAgain: ['再试一次', 'Try again', 'もう一度試す'],
  folderReturned: [
    '旧位置有 {count} 个文件又出现了，可能是同步软件放回来的。',
    'Files that are back in the old location: {count}. A sync app may have restored them.',
    '元の場所に {count} 件のファイルがまた現れました。同期ソフトが戻した可能性があります。'
  ],
  folderReleaseAgain: ['再删一次', 'Delete again', 'もう一度削除'],
  folderReleaseKeep: ['先留着', 'Keep for now', '今は残す'],
  folderRetained: [
    '旧位置还有 {count} 个文件暂时无法删除。',
    'The old location has {count} files that cannot yet be deleted.',
    '元の場所にまだ削除できないファイルが {count} 件あります。'
  ],
  folderFormer: [
    '旧位置还有 {count} 个文件，内容都已在新位置核对过。',
    'Files left in the old location ({count}) have all been verified in the new location.',
    '元の場所に残る {count} 件のファイルは、新しい場所で内容を確認済みです。'
  ],
  folderRelease: ['删除旧文件', 'Delete old files', '古いファイルを削除'],
  folderReleaseHint: [
    '如果用别的软件同步这个文件夹，请先等它同步完成。',
    'If another app syncs this folder, wait for it to finish first.',
    '別のソフトでこのフォルダーを同期している場合は、先に同期が終わるのを待ってください。'
  ],
  folderForeign: [
    '这里还有另一个资料库的内容（{count} 个文件）。',
    'This folder also contains data from another library ({count} files).',
    'ここには別のライブラリの内容もあります（{count} 件）。'
  ],
  folderOther: [
    '这个文件夹属于另一个学习库。',
    'This folder belongs to another library.',
    'このフォルダーは別のライブラリのものです。'
  ],
  folderNewer: [
    '请更新程序后再读取。',
    'Update the app to read this data.',
    'このフォルダーを読むにはアプリを更新してください。'
  ],
  folderDamaged: [
    '识别这个学习库的文件已损坏。',
    'The file identifying this library is damaged.',
    'ライブラリを識別するファイルが壊れています。'
  ],
  folderUnreadable: [
    '暂时打不开这个文件夹。',
    'This folder cannot be opened right now.',
    '今はこのフォルダーを開けません。'
  ],
  folderUnknown: [
    '暂时无法确定有多少项更改等待写入文件夹。',
    'The number of changes waiting for the folder is unavailable.',
    'フォルダーへの書き込みを待っている変更の件数を確認できません。'
  ],
  folderGone: [
    '文件夹中少了 {count} 张图片。Dropbox 只在有限时间内保留已删除的文件，请尽快在 Dropbox 中恢复图片。',
    'Images missing from the folder ({count}). Restore them in Dropbox soon. Dropbox keeps deleted files for a limited time.',
    'フォルダーから画像が {count} 件なくなりました。削除したファイルの保管期間には限りがあります。早めに Dropbox で復元してください。'
  ],
  folderAudioGone: [
    '文件夹中少了 {count} 张图片和 {recordings} 段保留的录音。Dropbox 仅在有限时间内保留已删除的文件，请尽快恢复。',
    'Missing from the folder — images ({count}), kept recordings ({recordings}). Restore them in Dropbox soon. Dropbox keeps deleted files for a limited time.',
    'フォルダーから画像 {count} 件と保持中の録音 {recordings} 件がなくなりました。削除ファイルの保管期間には限りがあります。早めに Dropbox で復元してください。'
  ],
  folderNoted: ['知道了', 'Got it', '確認しました'],
  folderRefused: [
    '未能将文件写入文件夹',
    'Could not save the file to the folder',
    'フォルダーにファイルを保存できませんでした'
  ],
  folderPending: [
    '{count} 项更改已保存在本机，等待写入文件夹。',
    '{count} changes are saved on this computer and waiting for the folder.',
    'このパソコンに保存した変更 {count} 件がフォルダーへの書き込みを待っています。'
  ],
  folderOne: [
    '1 项更改已保存在本机，等待写入文件夹。',
    'One change is saved on this computer and waiting for the folder.',
    'このパソコンに保存した変更 1 件がフォルダーへの書き込みを待っています。'
  ],
  folderLong: [
    '检查已持续两分钟，上次完成于 {time}。',
    'Checking for two minutes. Last checked {time}.',
    '確認を始めて2分経ちました。前回の確認は {time} です。'
  ],
  folderFirstLong: [
    '首次检查已持续两分钟。',
    'The first check has been running for two minutes.',
    '最初の確認を始めて2分経ちました。'
  ],
  folderLooking: [
    '正在检查所选文件夹…',
    'Checking the selected folder…',
    '選んだフォルダーを確認中…'
  ],
  folderChecking: ['正在检查…', 'Checking…', '確認中…'],
  folderChecked: ['上次检查于 {time}。', 'Last checked {time}.', '前回の確認は {time} です。'],
  folderIncomplete: [
    '上次检查有些内容未能读取。',
    'The last check could not read everything.',
    '前回の確認で一部を読み取れませんでした。'
  ],
  driveUnnamed: ['网盘', 'the cloud drive', 'クラウドドライブ'],
  driveUnnamedFirst: ['网盘', 'The cloud drive', 'クラウドドライブ'],
  driveConfirmed: [
    '{first} 已确认全部文件',
    '{first} has confirmed all files',
    '{first} がすべてのファイルを確認しました'
  ],
  drivePending: [
    '{drive} 还有 {count} 个文件未确认',
    '{count} files not yet confirmed by {drive}',
    '{drive} が未確認のファイル: {count} 件'
  ],
  drivePendingOne: [
    '{drive} 还有 {count} 个文件未确认',
    '{count} file not yet confirmed by {drive}',
    '{drive} が未確認のファイル: {count} 件'
  ],
  driveWaitingSaved: [
    '所有内容都已保存在这台电脑上。请让电脑开着，好让 {drive} 继续同步。{drive} 确认全部文件后，或者无法再查看时，程序会自己关闭。',
    'Everything is saved on this computer. Keep it on so that {drive} can go on syncing. Lingo Craft closes by itself once {drive} has confirmed all files, or when it can no longer check.',
    'すべてこのパソコンに保存されています。{drive} が同期を続けられるように、パソコンの電源を切らないでください。{drive} がすべてのファイルを確認するか、確認できなくなると、Lingo Craft は自動で閉じます。'
  ],
  driveWaitingDiscarded: [
    '请让电脑开着，好让 {drive} 继续同步。{drive} 确认全部文件后，或者无法再查看时，程序会自己关闭。',
    'Keep the computer on so that {drive} can go on syncing. Lingo Craft closes by itself once {drive} has confirmed all files, or when it can no longer check.',
    '{drive} が同期を続けられるように、パソコンの電源を切らないでください。{drive} がすべてのファイルを確認するか、確認できなくなると、Lingo Craft は自動で閉じます。'
  ],
  driveCloseNow: ['立即关闭', 'Close now', '今すぐ閉じる'],
  folderFull: ['重新读取全部内容', 'Read everything again', 'すべて読み直す'],
  folderFiles: [
    '有 {count} 个文件未能使用',
    'Files that could not be used ({count})',
    '使用できなかったファイル（{count} 件）'
  ],
  folderUnopened: ['无法打开', 'Cannot be opened', '開けません'],
  folderBroken: [
    '已损坏，保留原样',
    'Damaged and kept as it is',
    '破損しているためそのまま残しました'
  ],
  recordNewer: [
    '这条记录由新版程序写入。请更新程序。',
    'A newer version wrote this record. Update the app.',
    'この記録は新しいバージョンで作成されました。アプリを更新してください。'
  ],
  folderUpdate: [
    '请更新程序。输入的内容仍在这里。',
    'Update the app. Your text is still here.',
    'アプリを更新してください。入力した内容はここに残っています。'
  ],
  folderRestore: ['写回笔记和单词', 'Write notes and words back', 'ノートと単語を書き戻す'],
  folderRestoreHint: [
    '图片、录音、词典和自己的文件只能从原来的磁盘或网盘找回。',
    'Only the original drive can bring back images, recordings, dictionaries and your own files.',
    '画像、録音、辞書、ご自身のファイルは元のドライブからのみ復元できます。'
  ],
  folderOffline: [
    '请将此文件夹保留在这台电脑上（始终可离线使用）。',
    'Keep this folder on this computer (always available offline).',
    'このフォルダーはこのパソコンに保存してください（常にオフラインで利用可能）。'
  ],
  folderReady: [
    '数据已到，可以打开了。',
    'Your data has arrived. You can open it now.',
    'データが届きました。開けます。'
  ],
  folderWait: ['使用已有数据', 'Use existing data', '既存のデータを使う'],
  folderWaitHint: [
    '等笔记和单词从另一台电脑同步过来，再打开。',
    'Wait until your notes and words have synced from the other computer, then open them.',
    '別のパソコンのノートと単語が同期されるのを待ってから開きます。'
  ],
  folderStart: ['设置为新电脑', 'Set up as a new computer', '新しいパソコンとして設定'],
  folderStartHint: [
    '以前没用过 Lingo Craft 时才选：从零开始，没有笔记和单词。',
    'Only if you have never used Lingo Craft: start from scratch, without any notes or words.',
    'Lingo Craft を使ったことがない場合だけ選びます。ゼロから始め、ノートも単語もありません。'
  ],
  folderEmpty: ['新建空的学习库', 'Create an empty library', '空のライブラリを作る'],
  folderEmptyHint: [
    '现在的笔记和单词留在原来的文件夹，选回去就能继续用。',
    'Your current notes and words stay in their folder. Choose it again to go on with them.',
    '今のノートと単語は元のフォルダーに残ります。選び直せば続けて使えます。'
  ],
  folderNew: [
    '这个文件夹里还没有 Lingo Craft 的数据。',
    'This folder has no Lingo Craft data yet.',
    'このフォルダーには Lingo Craft のデータがまだありません。'
  ],
  folderNewBeside: [
    '这个文件夹里还没有 Lingo Craft 的数据。要把现在的资料带过去，请用“移到别处”。',
    'This folder has no Lingo Craft data yet. To take your current data along, use “Move elsewhere”.',
    'このフォルダーには Lingo Craft のデータがまだありません。今のデータを持っていくには「別の場所へ移す」を使ってください。'
  ],
  folderOpen: ['打开', 'Open', '開く'],
  folderKnown: [
    '打开这里的笔记和单词？',
    'Open the notes and words in this folder?',
    'このフォルダーのノートと単語を開きますか？'
  ],
  folderRecover: [
    '这台电脑记得这个文件夹。打开后可在设置中写回笔记和单词。',
    'This computer knows this folder. After opening it, you can write notes and words back in Settings.',
    'このパソコンで使ったフォルダーです。開いた後、設定からノートと単語を書き戻せます。'
  ],
  folderArriving: [
    '文件还在传输中，请稍后再选。',
    'Files are still arriving. Choose again later.',
    'ファイルの受信中です。後でもう一度選んでください。'
  ],
  folderUnclear: [
    '无法确定这个文件夹属于哪个学习库。',
    'We cannot tell which library this folder belongs to.',
    'どのライブラリのフォルダーか判断できません。'
  ],
  folderProgram: [
    '这个文件夹属于程序本身，更新或卸载程序时，里面的内容会被删除。请选择别的文件夹。',
    'This folder belongs to the app itself. Its contents are deleted when the app is updated or removed. Choose another folder.',
    'これはアプリ自身のフォルダーです。アプリの更新や削除のときに中身が消えます。別のフォルダーを選んでください。'
  ],
  folderFailed: [
    '操作失败，请重试。',
    'That did not work. Please try again.',
    '失敗しました。もう一度お試しください。'
  ],
  folderChanged: [
    '文件夹已改变，请重新选择。',
    'The folder changed. Choose again.',
    'フォルダーが変わりました。もう一度選んでください。'
  ],
  aboutSettings: ['关于', 'About', 'アプリについて'],
  aboutVersion: ['版本 {version}', 'Version {version}', 'バージョン {version}'],
  aboutLicence: [
    '许可证：GNU AGPL 3.0 或更高版本',
    'Licence: GNU AGPL 3.0 or later',
    'ライセンス：GNU AGPL 3.0 以降'
  ],
  aboutSource: ['源代码', 'Source', 'ソースコード'],
  aboutNotices: ['第三方组件许可证', 'Third-party licences', 'サードパーティのライセンス'],
  aboutNotOpened: [
    '无法打开，请重试。',
    'That could not be opened. Please try again.',
    '開けませんでした。もう一度お試しください。'
  ],
  aboutClose: [
    '手动运行安装程序或卸载程序之前，请先关闭 Lingo Craft，否则尚未保存的内容可能会丢失。',
    'Close Lingo Craft before you run its setup or remove it yourself. What is not saved yet can be lost otherwise.',
    'インストーラーの実行やアンインストールを自分で行う前に、Lingo Craft を閉じてください。保存されていない内容が失われることがあります。'
  ],
  updateLook: ['检查更新', 'Look for updates', '更新を確認'],
  updateLooking: [
    '正在检查更新。如有新版本会一并下载，可能需要几分钟。',
    'Looking for updates. A new version is downloaded too, which can take a few minutes.',
    '更新を確認しています。新しいバージョンがあればダウンロードも行うため、数分かかることがあります。'
  ],
  updateCurrent: ['这是最新版本。', 'This is the newest version.', '最新のバージョンです。'],
  updateReady: [
    '版本 {version} 已就绪，下次启动时使用。',
    'Version {version} is ready. It is used at the next start.',
    'バージョン {version} の準備ができました。次に起動したときから使われます。'
  ],
  updateRestart: ['重启以更新', 'Restart to Update', '再起動して更新'],
  updateNoAnswer: [
    '未从 GitHub 收到有效响应，请稍后再试。当前版本保持不变。',
    'No usable answer came from GitHub. Try again later. The present version stays.',
    'GitHub から有効な応答がありませんでした。しばらくしてからもう一度お試しください。今のバージョンはそのままです。'
  ],
  updateNotOurs: [
    '无法确认这是正确的更新，因此没有使用。当前版本保持不变。',
    'It could not be confirmed that this is the right update, so it was not used. The present version stays.',
    '正しい更新であることを確認できなかったため、使用しませんでした。今のバージョンはそのままです。'
  ],
  updateNotHere: [
    '此处无法使用更新功能。当前版本保持不变。',
    'Updates are not available here. The present version stays.',
    'ここでは更新機能を利用できません。今のバージョンはそのままです。'
  ],
  updateDisk: [
    '无法保存更新，请查看磁盘剩余空间。当前版本保持不变。',
    'The update could not be stored. Check the free space on the disk. The present version stays.',
    '更新を保存できませんでした。ディスクの空き容量を確認してください。今のバージョンはそのままです。'
  ],
  updatePreview: [
    '这是开发预览，不会获得更新。',
    'This is the development preview. It gets no updates.',
    'これは開発プレビューです。更新は届きません。'
  ],
  assistantDiscardEdits: [
    '放弃这段对话中未保存的内容？',
    'Discard unsaved changes in this conversation?',
    'この会話の未保存の変更を破棄しますか？'
  ],
  assistantDiscardEditsHint: [
    '切换后，未保存的消息和卡片上的修改会丢失。输入框里的问题会带到下一段对话。',
    'Switching will discard unsaved messages and card edits. Your draft question will go with you.',
    '切り替えると、未保存のメッセージとカードの編集内容が失われます。入力中の質問は次の会話に引き継がれます。'
  ],
  assistantKeepDraft: [
    '请先发送或清空已输入的问题。',
    'Send or clear your current question first.',
    '入力した質問を先に送信するか消去してください。'
  ],
  exampleNumber: ['例句 {number}', 'Example {number}', '例文 {number}'],
  folderLoss: [
    '还有编辑、复习答案或录音未能保存。继续会丢失未保存的内容。',
    'Some edits, review answers or recordings could not be saved. Continuing discards unsaved work.',
    '編集内容、復習の回答、録音の一部が保存できませんでした。続けると未保存の内容は失われます。'
  ],
  styleDiscard: [
    '放弃未保存的样式？',
    'Discard the unsaved style?',
    '未保存のスタイルを破棄しますか？'
  ],
  styleDiscardHint: [
    '关闭后会丢失刚才输入的样式。',
    'Closing will discard your style edits.',
    '閉じると入力したスタイルは失われます。'
  ],
  styleGone: [
    '这本词典已被删除。样式仍可复制。',
    'This dictionary was deleted. You can still copy the style.',
    'この辞書は削除されました。スタイルはコピーできます。'
  ],
  exampleRemoved: ['已删除。', 'Removed.', '削除しました。'],
  undoUnavailable: [
    '复习记录已变化，这次撤销没有生效。',
    'The review changed. Undo was not applied.',
    '復習記録が変わったため、取り消せませんでした。'
  ],
  reviewWriting: [
    '正在保存复习答案。',
    'Saving the review answer.',
    '復習の回答を保存しています。'
  ],
  exampleGone: [
    '例句已被删除。',
    'The example was already deleted.',
    'この例文はすでに削除されています。'
  ],
  reviewGone: [
    '卡片已被删除，答案没有保存。',
    'The card was deleted. Your answer was not saved.',
    'カードが削除されたため、回答は保存されませんでした。'
  ],
  reviewInvalid: [
    '答案格式有误，没有保存。',
    'The answer format was invalid. Your answer was not saved.',
    '回答の形式に誤りがあり、保存できませんでした。'
  ],
  discardAnswer: ['放弃答案', 'Discard answer', '回答を破棄'],
  discardRecording: ['放弃录音', 'Discard recording', '録音を破棄'],
  sourceGone: [
    '来源已被删除，录音尚未保存。',
    'The source was deleted. The recording is unsaved.',
    '元の資料が削除され、録音は未保存です。'
  ],
  recordingInvalid: [
    '录音格式有误，无法保存。',
    'The recording format cannot be saved.',
    'この録音形式では保存できません。'
  ],
  libraryLater: [
    '等资料库就绪后才能打开资料。',
    'You can open these files once the library is ready.',
    'ライブラリの準備ができたら資料を開けます。'
  ],
  folderLose: ['放弃修改并继续', 'Discard edits and continue', '変更を破棄して続ける'],
  folderPair: [
    '同一条笔记有两个版本。',
    'There are two versions of this note.',
    'このノートに2つの版があります。'
  ],
  noteChangedElsewhere: [
    '这条笔记已在另一台电脑上更改。重新打开可以看到最新版本（你这里已保存的内容不会丢）。',
    'This note was changed on another computer. Reopen it to see the latest version (what you saved here is kept).',
    'このノートは別のコンピューターで変更されました。開き直すと最新版を表示します（ここで保存した内容は失われません）。'
  ],
  noteReopen: ['重新打开', 'Reopen', '開き直す'],
  commonWord: ['常用', 'Common', 'よく使う'],
  saveWord: ['加入生词', 'Save word', '単語帳に追加'],
  wordSaved: ['已在生词中', 'Saved', '単語帳にあります'],
  close: ['关闭', 'Close', '閉じる'],
  selectionTools: ['选中文字的操作', 'Selection tools', '選択したテキストの操作'],
  selectionLookup: ['查词', 'Look up', '調べる'],
  selectionFullEntry: ['查看完整释义', 'Full entry', '詳しい意味を見る'],
  selectionImportedHits: [
    '导入的词典里也有：{names}',
    'Also in your dictionaries: {names}',
    'インポートした辞書にもあります：{names}'
  ],
  lookupBackToText: ['回到原文', 'Back to the text', '本文に戻る'],
  selectionKeep: ['保存摘录', 'Keep excerpt', '抜き書きを保存'],
  selectionExcerptSaved: [
    '已保存摘录，可以在"单词 → 摘录"中查看。',
    'Excerpt kept. See it under Words → Excerpts.',
    '抜き書きを保存しました。「単語 → 抜き書き」で見られます。'
  ],
  selectionWordSaved: [
    '已把"{word}"加入生词，并记下了这次在原文中遇到它的位置。',
    'Saved “{word}” with where you met it.',
    '「{word}」を単語帳に追加し、出会った場所も記録しました。'
  ],
  selectionNoPack: [
    '还没有安装基础语言包，请先在词典页安装。',
    'The base language pack is not installed yet. Install it on the Dictionary page first.',
    '基本言語パックがまだありません。先に辞書ページでインストールしてください。'
  ],
  selectionFailed: [
    '没有保存成功，请重试。',
    'Not saved. Try again.',
    '保存できませんでした。もう一度お試しください。'
  ],
  wordsTitle: ['生词与摘录', 'Words and excerpts', '単語と抜き書き'],
  wordsTab: ['生词', 'Words', '単語'],
  excerptsTab: ['摘录', 'Excerpts', '抜き書き'],
  wordsEmpty: ['还没有生词', 'No saved words yet', 'まだ単語がありません'],
  wordsEmptyHint: [
    '在词典页点"加入生词"，或在 PDF 里选中文字后点"查词"。',
    'Use “Save word” on the Dictionary page, or select text in a PDF and choose “Look up”.',
    '辞書ページの「単語帳に追加」、または PDF で文字を選んで「調べる」を使います。'
  ],
  wordsUnavailable: [
    '本机数据库暂时不可用。',
    'The local database is unavailable.',
    'ローカルデータベースを利用できません。'
  ],
  wordEncounters: ['遇到 {count} 次', 'met {count} times', '{count} 回出会った'],
  wordsBack: ['返回生词列表', 'Back to words', '単語一覧に戻る'],
  wordRemove: ['移出生词', 'Remove from words', '単語帳から外す'],
  wordNoDictionary: [
    '基础语言包里没有这个词的释义（或还没有安装）。',
    'No meaning from the base language pack (or it is not installed).',
    '基本言語パックに語義がありません（または未インストール）。'
  ],
  wordEncountersTitle: [
    '在原文中遇到（{count}）',
    'Met in your material ({count})',
    '資料で出会った場所（{count}）'
  ],
  wordNoEncounters: [
    '还没有记录在哪里遇到它。在 PDF 中选中它并加入生词，就会记录下来。',
    'No places recorded yet. Select it in a PDF and save it to record one.',
    'まだ記録がありません。PDF で選んで追加すると記録されます。'
  ],
  excerptsEmpty: ['还没有摘录', 'No excerpts yet', 'まだ抜き書きがありません'],
  excerptsEmptyHint: [
    '在 PDF 里选中文字后点"保存摘录"。',
    'Select text in a PDF and choose “Keep excerpt”.',
    'PDF で文字を選んで「抜き書きを保存」を使います。'
  ],
  excerptUnknownSource: [
    '资料不在这台电脑上',
    'Material not on this computer',
    'このコンピューターにない資料'
  ],
  excerptPage: ['第 {page} 页', 'page {page}', '{page} ページ'],
  excerptPageWithLabel: [
    '第 {page} 页（印刷页码 {label}）',
    'page {page} (printed {label})',
    '{page} ページ（印刷 {label}）'
  ],
  excerptFileChanged: [
    '文件已变动，位置可能对不上',
    'the file has changed; the place may not match',
    'ファイルが変わったため、位置が合わない可能性があります'
  ],
  openSource: ['回到原文', 'Open source', '原文へ'],
  reviewTab: ['复习', 'Review', '復習'],
  reviewCounts: [
    '待复习 {due} 个 · 今天还可学新词 {fresh} 个 · 今天已答 {done} 次',
    '{due} due · {fresh} new left today · {done} answered today',
    '復習 {due} 件 · 今日の新しい単語 残り {fresh} 件 · 今日の回答 {done} 回'
  ],
  reviewNew: ['新词', 'New', '新しい単語'],
  reviewReveal: ['显示答案', 'Show answer', '答えを見る'],
  reviewRate: ['记得怎么样', 'How well did you remember?', 'どのくらい覚えていたか'],
  reviewAgain: ['重来', 'Again', 'もう一度'],
  reviewHard: ['困难', 'Hard', '難しい'],
  reviewGood: ['良好', 'Good', '良い'],
  reviewEasy: ['容易', 'Easy', '簡単'],
  reviewKeys: [
    '空格键显示答案，数字键 1–4 选择。',
    'Space shows the answer; keys 1–4 choose.',
    'スペースで答えを表示、1〜4 キーで選択します。'
  ],
  reviewDone: ['今天的复习完成了', 'Done for today', '今日の復習は終わりました'],
  reviewNothing: ['现在没有要复习的词', 'Nothing to review now', '今は復習する単語がありません'],
  reviewNothingHint: [
    '在词典页或 PDF 中把词加入生词，就会出现在这里。',
    'Save words on the Dictionary page or in a PDF and they appear here.',
    '辞書ページや PDF で単語を追加すると、ここに表示されます。'
  ],
  reviewNext: ['下一次复习：{time}', 'Next review: {time}', '次の復習：{time}'],
  intervalMinutes: ['{count} 分钟', '{count} min', '{count} 分'],
  intervalHours: ['{count} 小时', '{count} h', '{count} 時間'],
  intervalDays: ['{count} 天', '{count} d', '{count} 日'],
  intervalMonths: ['{count} 个月', '{count} mo', '{count} か月'],
  intervalYears: ['{count} 年', '{count} y', '{count} 年'],
  otherForms: ['其他写法：', 'Also written: ', '別表記：'],
  onlyFor: ['仅用于 {forms}', 'only for {forms}', '{forms} のみ'],
  seeAlso: ['参见：{words}', 'See also: {words}', '参照：{words}'],
  antonyms: ['反义：{words}', 'Antonyms: {words}', '対義語：{words}'],
  notesTitle: ['笔记', 'Notes', 'ノート'],
  newNote: ['新建笔记', 'New note', '新規ノート'],
  untitledNote: ['无标题笔记', 'Untitled note', '無題のノート'],
  notesListLabel: ['笔记列表', 'Notes list', 'ノート一覧'],
  notesListFailed: [
    '笔记列表暂时读取失败。',
    'The notes list could not be loaded.',
    'ノート一覧を読み込めませんでした。'
  ],
  notesListTruncated: [
    '只显示最近更新的 500 篇笔记',
    'Showing the 500 most recently updated notes',
    '最近更新された 500 件のみ表示しています'
  ],
  notesEmpty: ['还没有笔记', 'No notes yet', 'ノートはまだありません'],
  notesEmptyHint: [
    '点击“新建笔记”开始记录。',
    'Choose “New note” to start writing.',
    '「新規ノート」を選んで書き始めましょう。'
  ],
  noteSelectTitle: ['选择一篇笔记', 'Choose a note', 'ノートを選択'],
  noteSelectHint: [
    '从列表中打开一篇笔记，或新建一篇。',
    'Open a note from the list, or create a new one.',
    '一覧からノートを開くか、新しく作成してください。'
  ],
  notesUnavailable: ['笔记暂时无法使用', 'Notes are unavailable', 'ノートを利用できません'],
  notesUnavailableHint: [
    '这台电脑上的笔记数据库没有成功打开。请重启应用；如果仍然出现，请查看开发日志。',
    'The notes database on this computer could not be opened. Restart the app; if this keeps happening, check the logs.',
    'このコンピューターのノートデータベースを開けませんでした。アプリを再起動し、続く場合はログを確認してください。'
  ],
  noteLoadFailed: [
    '无法读取这篇笔记。',
    'This note could not be read.',
    'このノートを読み込めませんでした。'
  ],
  noteReadOnly: [
    '这篇笔记由更新版本的应用保存，当前版本还不能打开它的正文。内容不会被修改。',
    'This note was saved by a newer version of the app, so its body cannot be opened here. It will not be changed.',
    'このノートは新しいバージョンのアプリで保存されたため、本文をここで開けません。内容は変更されません。'
  ],
  noteTitlePlaceholder: ['标题', 'Title', 'タイトル'],
  noteEditorLabel: ['笔记正文', 'Note body', 'ノート本文'],
  noteToolbar: ['格式', 'Formatting', '書式'],
  noteSaved: ['已保存', 'Saved', '保存済み'],
  noteUnsaved: ['有未保存的修改', 'Unsaved changes', '未保存の変更があります'],
  noteSaving: ['正在保存…', 'Saving…', '保存中…'],
  noteChecking: ['正在确认上次保存的结果…', 'Checking the last save…', '前回の保存結果を確認中…'],
  noteGone: [
    '这篇笔记已被永久删除。文字还在这里，可以复制。',
    'This note was permanently deleted. Your text is still here. You can copy it.',
    'このノートは完全に削除されました。入力した文章はここに残っているのでコピーできます。'
  ],
  noteSaveFailed: [
    '保存失败（{reason}）',
    'Save failed ({reason})',
    '保存に失敗しました（{reason}）'
  ],
  noteSaveFailedHint: [
    '修改仍保留在编辑器中。继续编辑或点击“重试”会再次保存，不会重复创建笔记。',
    'Your edits are still in the editor. Keep typing or choose Retry to save again; no duplicate note is created.',
    '編集内容はエディターに残っています。続けて入力するか「再試行」で再保存します。ノートが重複して作られることはありません。'
  ],
  noteRetry: ['重试', 'Retry', '再試行'],
  noteConflict: ['未保存：存在冲突', 'Not saved: conflict', '未保存：競合があります'],
  noteConflictHint: [
    '这篇笔记已在别处被修改，你的修改没有保存。载入最新版本会放弃编辑器中的修改。',
    'This note was changed elsewhere, so your edits were not saved. Loading the latest version discards the edits in the editor.',
    'このノートは別の場所で変更されたため、編集内容は保存されていません。最新版を読み込むとエディター内の編集は破棄されます。'
  ],
  noteReloadLatest: ['载入最新版本', 'Load latest version', '最新版を読み込む'],
  noteBold: ['加粗', 'Bold', '太字'],
  noteItalic: ['斜体', 'Italic', '斜体'],
  noteHeading: ['小标题', 'Heading', '見出し'],
  noteBulletList: ['项目列表', 'Bulleted list', '箇条書き'],
  noteOrderedList: ['编号列表', 'Numbered list', '番号付きリスト'],
  noteQuote: ['引用', 'Quote', '引用'],
  noteCodeBlock: ['代码块', 'Code block', 'コードブロック'],
  noteTable: ['插入表格', 'Insert table', '表を挿入'],
  noteUndo: ['撤销', 'Undo', '元に戻す'],
  noteRedo: ['重做', 'Redo', 'やり直し'],
  grammar: ['语法', 'Grammar', '文法'],
  coursesDescription: [
    '课程与学习材料会在这里按学习进度组织。',
    'Courses and study materials will be organized here around your progress.',
    '学習の進み具合に合わせて、コースや教材をここにまとめます。'
  ],
  vocabularyDescription: [
    '单词、生词与例句会在这里集中整理。',
    'Words, new vocabulary and examples will be collected here.',
    '単語や新しく覚えた言葉、例文をここにまとめます。'
  ],
  grammarDescription: [
    '语法知识与相关练习会在这里分类查看。',
    'Grammar topics and related practice will be organized here.',
    '文法の解説と関連する練習をここで確認できます。'
  ],
  studySpace: [
    '{section}空间已建立',
    '{section} space is ready',
    '{section}のページを用意しました'
  ],
  studyPending: [
    '页面占位 · 内容与学习功能尚未接入',
    'Page preview · Content and learning features are not connected yet',
    'ページのプレビュー · コンテンツと学習機能は未実装です'
  ],
  settings: ['设置', 'Settings', '設定'],
  theme: ['主题', 'Theme', 'テーマ'],
  lightMode: ['亮色', 'Light', 'ライト'],
  darkMode: ['深色', 'Dark', 'ダーク'],
  systemTheme: [
    '当前系统：{theme}',
    'Current system appearance: {theme}',
    '現在のシステム表示：{theme}'
  ],
  themeSaved: [
    '选择立即生效，并自动保存在这台电脑。',
    'Changes apply immediately and are saved on this computer.',
    '変更はすぐに反映され、この端末に保存されます。'
  ],
  themeSession: [
    '当前无法保存偏好，本次会话仍使用所选主题。',
    'The preference could not be saved. This theme still applies for this session.',
    '設定を保存できませんでした。このセッションでは選択したテーマを使います。'
  ],
  themeSystemHint: [
    '跟随系统时，会自动响应系统亮色和深色模式的变化。',
    'Follow system updates automatically when your system switches between light and dark.',
    'システムに合わせると、ライト・ダークの変更が自動で反映されます。'
  ],
  uiLanguage: ['界面语言', 'Language', '表示言語'],
  followSystem: ['跟随系统', 'Follow system', 'システムに合わせる'],
  systemLanguage: [
    '当前系统匹配：{language}',
    'System language match: {language}',
    '現在のシステム設定：{language}'
  ],
  languageSaved: [
    '选择立即生效，并自动保存在这台电脑。',
    'Changes apply immediately and are saved on this computer.',
    '変更はすぐに反映され、この端末に保存されます。'
  ],
  languageSession: [
    '当前无法保存偏好，本次会话中仍可切换语言。',
    'Preferences could not be saved. The language still applies for this session.',
    '設定を保存できませんでした。このセッションでは選択した言語を使えます。'
  ],
  languageFallback: [
    '系统语言不支持时，使用 English。',
    'English is used when the system language is not supported.',
    '対応していないシステム言語の場合は English を使います。'
  ],
  library: ['资料库', 'Library', 'ライブラリ'],
  mainNavigation: ['主导航', 'Main navigation', 'メインナビゲーション'],
  navigation: ['导航', 'Navigation', 'ナビゲーション'],
  navigationDescription: [
    '选择学习空间与资料库。',
    'Choose a study space or your library.',
    '学習ページやライブラリを選びます。'
  ],
  toggleNavigation: ['切换左侧导航', 'Toggle left navigation', '左ナビゲーションを切り替え'],
  navigationShortcut: [
    '切换左侧导航（Ctrl+B）',
    'Toggle left navigation (Ctrl+B)',
    '左ナビゲーションを切り替え（Ctrl+B）'
  ],
  filesStayLocal: [
    '文件留在你的电脑',
    'Your files stay on your computer',
    'ファイルはこの端末に保存されます'
  ],
  lightTheme: ['切换浅色主题', 'Switch to light theme', 'ライトテーマに切り替え'],
  darkTheme: ['切换深色主题', 'Switch to dark theme', 'ダークテーマに切り替え'],
  closePanel: ['关闭面板', 'Close panel', 'パネルを閉じる'],
  files: ['文件', 'Files', 'ファイル'],
  fileNavigation: ['资料文件导航', 'Library file navigation', '資料ファイルのナビゲーション'],
  currentLocation: ['当前位置', 'Current location', '現在の場所'],
  resourceCategories: ['资料分类', 'Resource categories', '資料の種類'],
  all: ['全部', 'All', 'すべて'],
  audio: ['音频', 'Audio', '音声'],
  searchResources: ['搜索资料', 'Search resources', '資料を検索'],
  searchPlaceholder: ['搜索文件名…', 'Search file names…', 'ファイル名を検索…'],
  supportedFormats: [
    '支持 PDF · MP3 · WAV · M4A · FLAC 等格式',
    'Supports PDF, MP3, WAV, M4A, FLAC and more',
    'PDF・MP3・WAV・M4A・FLAC などに対応'
  ],
  noMatches: ['没有匹配的资料', 'No matching resources', '一致する資料がありません'],
  emptyLibrary: [
    '资料库里还没有 PDF 或音频',
    'No PDFs or audio in the library yet',
    'ライブラリに PDF や音声はまだありません'
  ],
  noMatchesHint: [
    '试试其他关键词或切换分类。',
    'Try another search term or category.',
    '別の検索語や種類を試してください。'
  ],
  resourceList: ['资料列表', 'Resource list', '資料一覧'],
  resourceName: ['资料名称', 'Resource name', '資料名'],
  fileSize: ['大小', 'Size', 'サイズ'],
  showingItems: [
    '显示 {shown} / {total} 份资料',
    'Resources shown: {shown} / {total}',
    '{total} 件中 {shown} 件を表示'
  ],
  showMore: ['显示更多', 'Show more', 'さらに表示'],

  materialImport: ['导入…', 'Import…', '取り込む…'],
  materialPickFiles: ['选择文件…', 'Choose files…', 'ファイルを選択…'],
  materialPickFolder: ['选择文件夹…', 'Choose a folder…', 'フォルダーを選択…'],
  materialSelectAll: ['全选', 'Select all', 'すべて選択'],
  materialSelection: [
    '已选 {count} 个，共 {size}',
    '{count} selected · {size}',
    '{count} 件選択中、合計 {size}'
  ],
  materialBegin: ['导入', 'Import', '取り込む'],
  materialTruncated: [
    '文件太多，只列出了一部分。',
    'Only part of this folder is listed because it has too many entries.',
    'ファイルが多いため一部だけを表示しています。'
  ],
  materialImportProgress: [
    '正在收进 {done} / {of}',
    'Importing {done} / {of}',
    '取り込み中 {done} / {of}'
  ],
  materialCancelImport: ['取消', 'Cancel', 'キャンセル'],
  materialCancelled: ['已取消。', 'Cancelled. ', 'キャンセルしました。'],
  materialNothingImported: [
    '没有收进任何文件。原来的文件没有动。',
    'Nothing was imported. The originals are unchanged.',
    'ファイルは取り込まれませんでした。元のファイルは変更していません。'
  ],
  materialImportDetails: ['查看详情', 'Details', '詳細'],
  materialCloseEnd: ['关闭', 'Close', '閉じる'],
  materialUnfinished: ['没有收完的文件', 'Unfinished imports', '取り込みが終わっていないファイル'],
  materialUnfinishedWhole: [
    '大小与原件相同，尚未核实内容。',
    'Full size. The contents are unverified.',
    '元と同じサイズですが、内容は未確認です。'
  ],
  materialUnfinishedPartial: [
    '大小与原件不同，内容可能不完整。',
    'The size differs. The file may be incomplete.',
    'サイズが異なり、一部が欠けている可能性があります。'
  ],
  materialKeep: ['作为新资料收进', 'Import as a new item', '新しい資料として取り込む'],
  materialUnrecorded: [
    '没有记录的文件（{count}）',
    'Files without records ({count})',
    '記録のないファイル（{count} 件）'
  ],
  materialProblemChanged: [
    '原文件已更改，请重新选择。',
    'The source changed. Choose it again.',
    '元のファイルが変わりました。選び直してください。'
  ],
  materialProblemUnreadable: [
    '无法读取，请检查文件和访问权限。',
    'Check the file and its read permissions.',
    '読み込めません。ファイルとアクセス権を確認してください。'
  ],
  materialProblemUnsupported: [
    '不支持这种文件格式。',
    'This file type is unsupported.',
    'この形式には対応していません。'
  ],
  materialProblemNoSpace: [
    '磁盘空间不足。',
    'There is not enough disk space.',
    'ディスクの空き容量が足りません。'
  ],
  materialProblemPathTooLong: [
    '文件位置的名称过长。',
    'The file path is too long.',
    'ファイルのパスが長すぎます。'
  ],
  materialProblemInside: [
    '文件已在资料库文件夹内。',
    'The file is already inside the library folder.',
    'ファイルはすでにライブラリ内にあります。'
  ],
  materialProblemNewer: [
    '这条记录需要用较新版本的程序打开。',
    'This record requires a newer version of the app.',
    'この記録には新しいバージョンのアプリが必要です。'
  ],
  materialProblemRefused: [
    '现在无法写入这个资料库。',
    'This library cannot be written to right now.',
    '現在このライブラリに書き込めません。'
  ],
  materialProblemFailed: [
    '未能收进，请保留原件。',
    'Import failed. Keep the original.',
    '取り込めませんでした。元のファイルを残してください。'
  ],
  materialProblemBusy: [
    '请等本次导入结束。',
    'Wait for this import to finish.',
    '取り込みが終わるまでお待ちください。'
  ],
  materialProblemNoLibrary: [
    '请先选择资料库。',
    'Choose a library first.',
    '先にライブラリを選択してください。'
  ],
  importedNotice: [
    '已收进 {count} 个文件，都核对过。原来的文件没有动。',
    'Imported and verified {count} of the selected files. The originals are unchanged.',
    '{count} 件を取り込み、確認しました。元のファイルは変更していません。'
  ],
  importedUnregistered: [
    '有 {count} 个文件未能收进。请保留原件。',
    'Could not import {count} of the selected files. Keep the originals.',
    '{count} 件を取り込めませんでした。元のファイルは残してください。'
  ],
  connection: [
    '无法连接本地资料库服务，请重启应用后再试。',
    'Could not connect to the local library service. Restart the app and try again.',
    'ローカルライブラリに接続できません。アプリを再起動してください。'
  ],
  openPdf: ['阅读', 'Read', '読む'],
  openAudio: ['播放', 'Play', '再生'],
  readerBack: ['返回资料库', 'Back to library', 'ライブラリに戻る'],
  readerLoading: ['正在打开…', 'Opening…', '開いています…'],

  reader_other_content: [
    '文件内容与资料库的记录不同。',
    'The file differs from the library record.',
    'ファイルの内容がライブラリの記録と異なります。'
  ],
  reader_other_edition: [
    '这是在另一个版本里记下的。',
    'This was saved in another edition.',
    'これは別の版で記録されました。'
  ],
  reader_not_found: [
    '找不到这份资料。',
    'This item could not be found.',
    'この資料が見つかりません。'
  ],
  reader_missing_file: [
    '还没有到这台电脑。',
    'The file has not arrived on this computer yet.',
    'このファイルはまだこのパソコンに届いていません。'
  ],
  reader_database_unavailable: [
    '本机数据库暂时不可用，无法打开资料。',
    'The local database is unavailable, so the file cannot be opened.',
    'ローカルデータベースを利用できないため、開けません。'
  ],
  reader_no_library: [
    '还没有选择资料库。',
    'No library is selected yet.',
    'ライブラリがまだ選ばれていません。'
  ],
  reader_invalid_request: ['无效的请求。', 'Invalid request.', '無効なリクエストです。'],
  reader_load_failed: [
    '文件读取失败。如果它在网盘里，可能还没下载完成或暂时离线，请稍后再试。',
    'The file could not be read. If it is in a cloud drive it may still be downloading or offline; try again later.',
    'ファイルを読み込めませんでした。クラウドドライブ上の場合、ダウンロード中かオフラインの可能性があります。後でもう一度お試しください。'
  ],
  readerRetry: ['重试', 'Try again', '再試行'],
  previousPage: ['上一页', 'Previous page', '前のページ'],
  nextPage: ['下一页', 'Next page', '次のページ'],
  pageNumber: ['页码', 'Page number', 'ページ番号'],
  pageTotal: ['/ {total}', '/ {total}', '/ {total}'],
  printedPage: ['印刷页码 {label}', 'Printed page {label}', '印刷ページ {label}'],
  zoomIn: ['放大', 'Zoom in', '拡大'],
  zoomOut: ['缩小', 'Zoom out', '縮小'],
  fitWidth: ['适合宽度', 'Fit width', '幅に合わせる'],
  skipBack: ['后退 5 秒', 'Back 5 seconds', '5 秒戻る'],
  skipForward: ['前进 5 秒', 'Forward 5 seconds', '5 秒進む'],
  playbackRate: ['播放速度', 'Playback speed', '再生速度'],
  speechSettings: ['语音服务', 'Voice services', '音声サービス'],
  speechSettingsDescription: [
    '朗读用 Google 和 Azure 的云端声音。密钥只保存在这台电脑上，由系统加密，不会同步到其他电脑，也不会再显示出来。',
    'Read-aloud uses cloud voices from Google and Azure. Keys stay on this computer, encrypted by the system; they are not synced and are never shown again.',
    '読み上げには Google と Azure のクラウド音声を使います。キーはこのパソコンにだけ、システムで暗号化して保存され、同期されず、再表示もされません。'
  ],
  speechEncryptionUnavailable: [
    '这台电脑现在无法加密保存密钥，所以暂时不能保存。',
    'This computer cannot encrypt keys right now, so they cannot be saved.',
    'このパソコンでは今キーを暗号化できないため、保存できません。'
  ],
  speechGoogle: ['Google（Chirp 3 HD）', 'Google (Chirp 3 HD)', 'Google（Chirp 3 HD）'],
  speechAzure: ['Azure（神经网络声音）', 'Azure (Neural voices)', 'Azure（ニューラル音声）'],
  speechGoogleHint: [
    '默认朗读服务。填入 Google Cloud 控制台"凭据"页里的 API 密钥。',
    'The default read-aloud service. Enter the API key from the Credentials page of the Google Cloud console.',
    '標準の読み上げサービスです。Google Cloud コンソールの「認証情報」にある API キーを入力します。'
  ],
  speechAzureHint: [
    '对照朗读，Google 不可用时也会用它。填入 Azure 语音资源"密钥和终结点"里的密钥 1 和区域。',
    'For comparison, and used when Google is unavailable. Enter Key 1 and the region from the Keys and Endpoint page of the Azure Speech resource.',
    '比較用で、Google が使えないときにも使います。Azure 音声リソースの「キーとエンドポイント」にあるキー 1 とリージョンを入力します。'
  ],
  speechConfigured: ['已设置', 'Set up', '設定済み'],
  speechNotConfigured: ['未设置', 'Not set up', '未設定'],
  speechKey: ['密钥', 'Key', 'キー'],
  speechKeyReplace: [
    '输入新密钥可以替换',
    'Enter a new key to replace it',
    '新しいキーを入力すると置き換えます'
  ],
  speechRegion: ['区域', 'Region', 'リージョン'],
  speechSave: ['保存', 'Save', '保存'],
  speechRemove: ['删除密钥', 'Remove key', 'キーを削除'],
  speechSaved: ['已保存。', 'Saved.', '保存しました。'],
  speechRemoved: ['已删除。', 'Removed.', '削除しました。'],
  speechVoice: ['声音', 'Voice', '音声'],
  speechVoiceJa: ['日语声音', 'Japanese voice', '日本語の音声'],
  speechVoiceEn: ['英语声音（美式）', 'English voice (US)', '英語の音声（米国）'],
  speechFemale: ['女声', 'female', '女性'],
  speechMale: ['男声', 'male', '男性'],
  speechTest: ['试听并测试', 'Listen and test', '試聴してテスト'],
  speechTestOk: [
    '连接正常，正在播放试听。',
    'Connected. Playing the sample.',
    '接続できました。サンプルを再生しています。'
  ],
  speak: ['朗读', 'Read aloud', '読み上げ'],
  speakWith: ['用 {provider} 朗读', 'Read with {provider}', '{provider} で読み上げ'],
  speakSource: ['声音来自 {provider}', 'Voice from {provider}', '{provider} の音声'],
  speakFallback: [
    '{from} 没有成功，改用了 {provider}',
    '{from} failed, so {provider} was used',
    '{from} が失敗したため {provider} を使いました'
  ],
  speechErrorNotConfigured: [
    '还没有设置语音服务（设置 → 语音服务）。',
    'No voice service is set up yet (Settings → Voice services).',
    '音声サービスがまだ設定されていません（設定 → 音声サービス）。'
  ],
  speechErrorUnauthorized: [
    '密钥被拒绝：请检查密钥、区域，以及服务是否已启用。',
    'The key was refused: check the key, the region and that the service is enabled.',
    'キーが拒否されました。キー、リージョン、サービスが有効かを確認してください。'
  ],
  speechErrorRateLimited: [
    '请求太多或额度已用完，请稍后再试。',
    'Too many requests or the allowance is used up. Try again later.',
    'リクエストが多すぎるか、上限に達しました。しばらくしてからお試しください。'
  ],
  speechErrorNetwork: [
    '连不上语音服务：请检查网络（Azure 还要检查区域）。',
    'Cannot reach the voice service: check the network (and the region for Azure).',
    '音声サービスに接続できません。ネットワーク（Azure はリージョンも）を確認してください。'
  ],
  speechErrorUnavailable: [
    '语音服务暂时不可用，请稍后再试。',
    'The voice service is temporarily unavailable. Try again later.',
    '音声サービスが一時的に利用できません。しばらくしてからお試しください。'
  ],
  speechErrorInvalid: [
    '内容不符合要求（例如密钥格式不对，或文字太长）。',
    'The input is not accepted (for example a malformed key or text that is too long).',
    '入力が受け付けられません（キーの形式が違う、文字が長すぎるなど）。'
  ],
  speechErrorFailed: [
    '朗读没有完成，请重试。',
    'Read-aloud did not complete. Try again.',
    '読み上げできませんでした。もう一度お試しください。'
  ],
  speechErrorPlayback: [
    '声音无法播放。',
    'The audio could not be played.',
    '音声を再生できませんでした。'
  ],
  speakingPractice: ['跟读', 'Speaking practice', '音読練習'],
  speakingErrorFailed: [
    '跟读操作未完成，请重试。',
    'Speaking practice did not complete. Try again.',
    '音読練習を完了できませんでした。もう一度お試しください。'
  ],
  speakingDescription: [
    '先听示范，再录音。Azure 会对照目标文字评分，录音会存入文件夹。',
    'Listen first, then record yourself. Azure scores your reading and the recording goes to the folder.',
    'お手本を聞いてから録音してください。Azure が採点し、録音はフォルダーに保存されます。'
  ],
  speakingRecord: ['开始录音', 'Start recording', '録音を開始'],
  speakingAgain: ['再练一次', 'Try again', 'もう一度'],
  speakingAssessing: ['正在评测…', 'Assessing…', '採点中…'],
  speakingHint: [
    '按下后开始录音，读完点"结束并评测"。最长 30 秒。',
    'Recording starts when you press it; press "Finish and assess" when done. Up to 30 seconds.',
    '押すと録音が始まります。読み終えたら「終了して採点」を押してください。最長 30 秒です。'
  ],
  speakingRecording: ['录音中 {seconds} 秒', 'Recording {seconds} s', '録音中 {seconds} 秒'],
  speakingFinish: ['结束并评测', 'Finish and assess', '終了して採点'],
  speakingCancel: ['取消', 'Cancel', 'キャンセル'],
  speakingMicDenied: [
    '没有拿到麦克风：请在 Windows"设置 → 隐私和安全性 → 麦克风"里允许桌面应用使用麦克风。',
    'No microphone access: allow desktop apps to use the microphone in Windows Settings → Privacy & security → Microphone.',
    'マイクを使えません。Windows の「設定 → プライバシーとセキュリティ → マイク」でデスクトップアプリに許可してください。'
  ],
  speakingNoMic: [
    '找不到可以用的麦克风。',
    'No usable microphone was found.',
    '使えるマイクが見つかりません。'
  ],
  speakingNoSpeech: [
    '没有录到有效的声音，请再录一次（不计分）。',
    'No usable speech was recorded. Please record again (not scored).',
    '有効な音声が録音されませんでした。もう一度録音してください（採点しません）。'
  ],
  speakingNoSpeechShort: ['没有录到声音', 'No speech', '音声なし'],
  speakingPending: [
    '录音已保存，评测还没有完成。',
    'The recording is saved; the assessment has not finished.',
    '録音は保存しました。採点はまだ終わっていません。'
  ],
  speakingPendingShort: ['待评测', 'Not assessed', '未採点'],
  speakingRetry: ['重新评测', 'Assess again', 'もう一度採点'],
  speakingHistory: ['之前的练习', 'Earlier attempts', 'これまでの練習'],
  speakingHistoryScore: ['综合 {score}', 'Overall {score}', '総合 {score}'],
  speakingScorePronunciation: ['综合', 'Overall', '総合'],
  speakingScoreAccuracy: ['准确度', 'Accuracy', '正確さ'],
  speakingScoreFluency: ['流利度', 'Fluency', '流暢さ'],
  speakingScoreCompleteness: ['完整度', 'Completeness', '完全さ'],
  speakingNotProvided: ['不提供', 'n/a', 'なし'],
  speakingWordsTitle: [
    '建议重听、重练的地方',
    'Worth listening to and practising again',
    'もう一度聞いて練習したいところ'
  ],
  speakingNothingFlagged: [
    '这次没有特别需要重练的词。',
    'Nothing stands out to practise this time.',
    '今回は特に練習し直す語はありません。'
  ],
  speakingPractiseAgain: ['建议重练', 'practise', '要練習'],
  speakingOmission: ['漏读', 'missed', '読み落とし'],
  speakingInsertion: ['多读', 'extra', '余分'],
  speakingRecognized: ['识别到：', 'Heard:', '認識結果：'],
  speakingSource: [
    '评分来自 Azure 发音评测，是参考，不是唯一标准。',
    'Scores come from Azure pronunciation assessment: a guide, not the only standard.',
    '採点は Azure の発音評価によるもので、目安です。'
  ],
  speakingMyRecording: ['我的录音', 'My recording', '自分の録音'],

  aiSettings: ['AI 服务', 'AI services', 'AI サービス'],
  aiAllowPlan: ['启用 ChatGPT 套餐', 'Enable ChatGPT plan', 'ChatGPT プランを有効にする'],
  // Spec C5: the four reasons a signed-in account cannot send.
  aiPlanEnableReason: [
    '这个账户还没有启用 ChatGPT 套餐。启用后才能用它发送。',
    'The ChatGPT plan is not enabled for this account. Enable it to send with this account.',
    'このアカウントでは ChatGPT プランが有効になっていません。有効にすると送信できます。'
  ],
  aiPlanSignInAgainReason: [
    '登录已过期，请重新登录。',
    'The session expired. Sign in again.',
    'セッションの有効期限が切れました。もう一度サインインしてください。'
  ],
  aiPlanRenewalUnconfirmedReason: [
    '无法确认上一次会话续期是否成功，请重新登录。',
    'The last session renewal could not be confirmed. Sign in again.',
    '前回のセッション更新を確認できませんでした。もう一度サインインしてください。'
  ],
  aiPlanWaitingReason: [
    '服务暂时暂停了续期，稍后会自动恢复，无需重新登录。',
    'The service has paused renewal for now; this account resumes by itself shortly.',
    'サービスが一時的に更新を止めています。しばらくすると自動で再開します。'
  ],
  aiTechnicalDetails: ['技术细节', 'Technical details', '技術的な詳細'],
  aiOtherAccount: ['切换账户', 'Switch account', 'アカウントを切り替え'],
  assistantAccount: ['账户', 'Account', 'アカウント'],
  assistantAccountNumber: ['账户 {count}', 'Account {count}', 'アカウント {count}'],
  aiChatgptSignIn: ['登录', 'Sign in', 'サインイン'],
  aiChatgptUseAccount: ['使用此账户', 'Enable this account', 'このアカウントを使う'],
  aiChatgptRetrySignOut: ['重试退出', 'Retry sign-out', 'サインアウトを再試行'],
  aiChatgptReloadStatus: ['重新读取账户', 'Reload accounts', 'アカウントを再読み込み'],
  aiChatgptRevocationUnconfirmed: [
    '远端撤销未确认',
    'Revocation unconfirmed',
    'サーバー側の無効化を未確認'
  ],
  aiChatgptRegistration: [
    '本机记录 {count}',
    'Local account {count}',
    'この端末のアカウント {count}'
  ],
  aiAccountLimit: [
    '已保存 {count}/{count} 个注册。移除已退出或未完成的注册后可继续添加。',
    '{count}/{count} registrations saved. Remove a signed-out or unfinished registration to add another.',
    '{count}/{count} 件登録済みです。サインアウト済みまたは未完了の登録を削除すると追加できます。'
  ],
  chatViewList: ['查看对话', 'View conversations', '会話を表示'],
  chatManageHistory: ['管理历史', 'Manage history', '履歴を管理'],
  chatCurrentIncluded: [
    '包括当前对话。',
    'Includes the current conversation.',
    '現在の会話も対象です。'
  ],
  chatCurrentExcluded: [
    '不包含当前对话。',
    'The current conversation is outside this selection.',
    '現在の会話は対象外です。'
  ],
  aiChatgptAdd: ['添加账户', 'Add account', 'アカウントを追加'],
  aiChatgptForget: ['移除本机账户', 'Remove saved account', '保存したアカウントを削除'],
  aiChatgptForgetExplain: [
    '将从这台电脑移除此账户的登录记录和模型设置。',
    'This removes the account’s saved sign-in and model settings from this device.',
    'この端末からアカウントのサインイン情報とモデル設定を削除します。'
  ],
  aiSignOut: ['退出登录', 'Sign out', 'サインアウト'],
  aiChatgptSignOutTitle: [
    '退出此账户？',
    'Sign out of this account?',
    'このアカウントからサインアウトしますか？'
  ],
  aiChatgptSignOutExplain: [
    '本机登录凭证将被清除。账户记录和模型设置会保留。',
    'The saved sign-in credentials will be cleared from this device. The account and model settings will be kept.',
    'この端末からサインイン認証情報を削除します。アカウントとモデルの設定は保持されます。'
  ],
  aiSignInAgain: ['重新登录', 'Sign in again', '再度サインイン'],
  aiCancelSignIn: ['取消登录', 'Cancel sign-in', 'サインインをキャンセル'],
  aiChatgptUnreadable: [
    '无法读取本机 ChatGPT 凭证。请检查系统密钥库，或选择 API 服务。',
    'The local ChatGPT credentials could not be read. Check system credential storage or choose an API service.',
    '端末の ChatGPT 認証情報を読み取れません。システムの認証情報ストアを確認するか、API サービスを選択してください。'
  ],
  aiModel: ['模型', 'Model', 'モデル'],
  aiRefreshModels: ['刷新模型', 'Refresh models', 'モデルを更新'],
  aiRefreshingModels: ['正在刷新模型…', 'Refreshing models…', 'モデルを更新中…'],
  aiLoadingModels: ['正在读取模型…', 'Loading models…', 'モデルを読み込み中…'],
  aiEmptyModels: [
    '当前连接没有可用模型',
    'No models available for this connection',
    'この接続で利用できるモデルがありません'
  ],
  // Spec C2: a registration OpenAI rejected during renewal.
  aiErrorClientConfiguration: [
    'OpenAI 拒绝了这个注册。请移除本机账户，然后重新添加。',
    'OpenAI rejected this registration. Remove the saved account, then add it again.',
    'OpenAI がこの登録を拒否しました。保存したアカウントを削除してから、もう一度追加してください。'
  ],
  aiErrorNoCompatibleModels: [
    '密钥通过目录验证，但没有可用的兼容模型。',
    'The key can read the catalog, but no compatible model is available.',
    'キーで一覧を取得できましたが、対応モデルがありません。'
  ],
  aiManagePlanUsage: [
    '管理 ChatGPT 套餐用量',
    'Manage ChatGPT plan usage',
    'ChatGPT プランの使用量を管理'
  ],
  aiErrorNotConfigured: ['还没有设置。', 'Not set up yet.', 'まだ設定されていません。'],
  aiErrorPlanDisabled: [
    '已登录，但没有允许本应用使用 ChatGPT 套餐。点"启用 ChatGPT 套餐"并在浏览器里允许，或者改用 API 密钥。',
    'Signed in, but this app is not allowed to use your ChatGPT plan. Press "Enable ChatGPT plan" and allow it in the browser, or use an API key.',
    'サインイン済みですが、ChatGPT プランの利用が許可されていません。「ChatGPT プランを有効にする」を押してブラウザで許可するか、API キーを使ってください。'
  ],
  aiErrorSignInCancelled: [
    '登录已取消。',
    'Sign-in was cancelled.',
    'サインインはキャンセルされました。'
  ],
  aiErrorSignInDeclined: [
    '授权被拒绝。如需使用，请重新登录并允许访问。',
    'Authorization was declined. Sign in again to grant access.',
    '承認が拒否されました。利用するにはもう一度サインインしてアクセスを許可してください。'
  ],
  aiErrorSignInTimeout: [
    '等了 5 分钟没有完成登录，请再试一次。',
    'Sign-in did not finish within 5 minutes. Please try again.',
    '5 分以内にサインインが終わりませんでした。もう一度お試しください。'
  ],
  aiErrorSignInFailed: [
    '登录没有完成（返回的信息无法验证），请再试一次。',
    'Sign-in did not complete (the answer could not be verified). Please try again.',
    'サインインできませんでした（応答を検証できませんでした）。もう一度お試しください。'
  ],
  // Spec A9: one text per error kind (the English texts are the specification's).
  aiErrorUnauthorized: [
    '登录已失效或密钥被拒绝。请重新登录或检查密钥。',
    'The sign-in expired or the key was refused. Sign in again or check the key.',
    'サインインの有効期限が切れたか、キーが拒否されました。もう一度サインインするか、キーを確認してください。'
  ],
  aiErrorForbidden: [
    '服务拒绝了这个账户、密钥或模型的访问。请检查 AI 设置。',
    'The service denied access for this account, key or model. Check AI settings.',
    'サービスがこのアカウント、キー、またはモデルへのアクセスを拒否しました。AI 設定を確認してください。'
  ],
  aiErrorNotEligible: [
    '这个账户或工作区目前不能在本应用里使用 ChatGPT 套餐。',
    'ChatGPT plan use is not available for this account or workspace.',
    'このアカウントまたはワークスペースでは ChatGPT プランを使えません。'
  ],
  aiErrorUsageLimit: [
    '已达到用量额度。请查看套餐或账单上限，或换一种连接方式。',
    'The usage quota has been reached. Review the plan or billing limits, or choose another connection.',
    '利用枠の上限に達しました。プランや請求の上限を確認するか、別の接続を選んでください。'
  ],
  aiErrorRateLimited: [
    '请求太频繁。请稍等片刻再试。',
    'Too many requests. Wait a moment, then try again.',
    'リクエストが多すぎます。少し待ってから、もう一度お試しください。'
  ],
  aiErrorSearchUnavailable: [
    '这个连接或模型不能联网搜索。请关闭“联网搜索”后重新发送，或换一种连接方式。',
    'Web search is not available for this connection or model. Turn off Web search and send again, or choose another connection.',
    'この接続またはモデルではウェブ検索を使えません。ウェブ検索をオフにして送信し直すか、別の接続を選んでください。'
  ],
  aiErrorTimeout: [
    '服务响应超时。请再试一次。',
    'The service timed out. Try again.',
    'サービスがタイムアウトしました。もう一度お試しください。'
  ],
  aiErrorUnreadable: [
    '无法读取服务的回复。',
    'The service reply could not be read.',
    'サービスの応答を読み取れませんでした。'
  ],
  aiErrorAttachmentMissing: [
    '附件已经不在了，请重新上传后再发送。',
    'An attached file is no longer here. Upload it again and send.',
    '添付ファイルがありません。もう一度アップロードして送信してください。'
  ],
  assistantSourceCount: ['来源 · {count}', 'Sources · {count}', '参照元 · {count}'],
  assistantLocalSources: ['应用内资料', 'Workspace sources', 'アプリ内の資料'],
  assistantReplyDetails: ['回答详情', 'Reply details', '回答の詳細'],
  assistantRequestedModel: ['请求模型 {model}', 'Requested model {model}', '要求モデル {model}'],
  assistantReturnedModel: ['返回模型 {model}', 'Returned model {model}', '応答モデル {model}'],
  assistantFinishReason: ['结束原因 {reason}', 'Finish {reason}', '終了理由 {reason}'],
  assistantInputTokens: ['输入 {count} token', 'Input tokens {count}', '入力トークン {count}'],
  assistantOutputTokens: ['输出 {count} token', 'Output tokens {count}', '出力トークン {count}'],
  assistantOpenSourceFailed: [
    '无法在浏览器中打开此链接',
    'Could not open this link in your browser',
    'ブラウザーでリンクを開けませんでした'
  ],
  assistantSaveReplyFile: ['保存文件', 'Save file', 'ファイルを保存'],
  assistantSaveReplyFileFailed: [
    '无法保存此文件',
    'Could not save this file',
    'ファイルを保存できませんでした'
  ],
  assistantCitationNumber: [
    '来源 {count} · {title}',
    'Source {count} · {title}',
    '参照元 {count} · {title}'
  ],
  assistantWebSearch: ['联网搜索', 'Web search', 'ウェブ検索'],
  // 0116: the assistant's two modes and its input box.
  resizeAssistant: ['调整助手宽度', 'Resize the assistant', 'アシスタントの幅を調整'],
  assistantPopOut: ['改为浮窗', 'Pop out', 'フローティング表示'],
  assistantDock: ['停靠到右侧', 'Dock on the right', '右側に固定'],
  assistantMoveResize: [
    '移动或调整浮窗大小',
    'Move or resize the floating assistant',
    'フローティング表示の移動・サイズ変更'
  ],
  assistantMoveResizeHint: [
    '方向键移动，Shift 加方向键调整大小。',
    'Arrow keys move. Shift and arrow keys resize.',
    '矢印キーで移動、Shift と矢印キーでサイズ変更。'
  ],
  assistantMore: ['添加到消息', 'Add to message', 'メッセージに追加'],
  assistantExpand: ['打开 AI 助手', 'Open the AI assistant', 'AI アシスタントを開く'],
  assistantCollapse: ['关闭助手', 'Close assistant', 'アシスタントを閉じる'],
  assistantDraftAttachments: ['附件 · {count}', 'Attachments · {count}', '添付ファイル · {count}'],
  assistantAttachFiles: ['上传文件', 'Upload files', 'ファイルをアップロード'],
  assistantDropHere: ['松开即可附上文件', 'Drop to attach', 'ドロップして添付'],
  assistantRemoveFile: ['移除 {name}', 'Remove {name}', '{name} を削除'],
  assistantChoosingFile: ['正在选择文件…', 'Choosing files…', 'ファイルを選択中…'],
  assistantReadingFile: ['正在读取 {name}…', 'Reading {name}…', '{name} を読み込み中…'],
  assistantFileMissing: ['附件不可用', 'File unavailable', '添付ファイルを利用できません'],
  assistantFilesOnly: [
    '请看附件。',
    'Please look at the attached files.',
    '添付ファイルを見てください。'
  ],
  assistantFilesLeftOut: [
    '这次没有再发送较早的 {count} 个文件（一次最多 20 MB）。',
    '{count} earlier file(s) were not sent again this time (20 MB per request).',
    '前のファイル {count} 個は今回送信していません（1 回 20 MB まで）。'
  ],
  assistantFileRejected: [
    '“{name}”没有附上：{reason}',
    '“{name}” was not attached: {reason}',
    '「{name}」は添付できません：{reason}'
  ],
  assistantFileUnsupported: [
    '只支持 PNG、JPEG、WebP 图片和 PDF',
    'only PNG, JPEG and WebP images and PDFs are supported',
    'PNG・JPEG・WebP の画像と PDF のみ対応しています'
  ],
  assistantFileTooLarge: [
    '图片不超过 3.75 MB，PDF 不超过 20 MB',
    'images up to 3.75 MB, PDFs up to 20 MB',
    '画像は 3.75 MB、PDF は 20 MB まで'
  ],
  assistantFileUnreadable: [
    '读不出这个文件',
    'the file could not be read',
    'ファイルを読めませんでした'
  ],
  assistantFileFull: [
    '暂时没有足够空间，请保存对话或移除待发文件后重试',
    'there is not enough room. Save the conversation or remove a draft file and try again',
    '空き容量が足りません。会話を保存するか、送信前のファイルを外してから再試行してください'
  ],
  assistantFileCount: ['每条最多 5 个文件', 'at most 5 files per message', '1 件につき 5 個まで'],
  assistantFileTotal: [
    '一条消息的文件合计不超过 20 MB',
    'files with one message total at most 20 MB',
    '1 件のファイルは合計 20 MB まで'
  ],
  assistantModelMenu: ['模型和推理强度', 'Model and reasoning', 'モデルと推論の強さ'],
  assistantWebSearchUnsupported: [
    '当前连接或模型暂不支持联网搜索',
    'Web search is unavailable for this connection or model',
    '現在の接続またはモデルではウェブ検索を利用できません'
  ],
  assistantWebSearchSent: ['联网搜索', 'Web search', 'ウェブ検索'],
  assistantWebSources: ['网页来源', 'Web sources', 'ウェブの出典'],
  assistantWebSearches: [
    '本轮搜索网页 {count} 次',
    'Searched the web {count} time(s)',
    'ウェブを {count} 回検索しました'
  ],
  // Spec A5, E: shown in the reply, outside the fold.
  assistantWebSearchIncomplete: [
    '联网搜索没有完成。',
    'Web search did not complete.',
    'ウェブ検索は完了しませんでした。'
  ],
  // Spec D7: the "+" menu when nothing is connected.
  assistantWebSearchNoConnection: [
    '连接 AI 服务后才能联网搜索',
    'Web search needs a connected AI service',
    'ウェブ検索には AI サービスへの接続が必要です'
  ],
  // Spec A14, E: the saved conversation kept only its newest rounds.
  assistantHistoryOmitted: [
    '较早的消息已省略。',
    'Earlier messages were omitted.',
    '以前のメッセージは省略されました。'
  ],
  // Spec A14, E: nothing more can be left out of the conversation.
  assistantConversationFull: [
    '这段对话已满。请开始新对话。',
    'This conversation is full. Start a new chat.',
    'この会話はいっぱいです。新しい会話を始めてください。'
  ],
  // Spec D5: task list checkboxes.
  assistantTaskDone: ['已完成的任务', 'Completed task', '完了したタスク'],
  assistantTaskOpen: ['未完成的任务', 'Open task', '未完了のタスク'],
  assistantWebLinks: [
    '回答里的链接（服务没有标注为引用，请自己核对）',
    'Links in the answer (not marked as citations by the service; please check them)',
    '回答内のリンク（サービスが引用として示していないため、ご自身で確認してください）'
  ],
  assistantWebSearchesUnreported: [
    '服务没有回报这一轮的搜索记录',
    'The service did not report searches for this turn',
    'サービスはこの回の検索記録を返しませんでした'
  ],
  assistantWebSearchesNone: [
    '本轮没有搜索网页',
    'No web search this time',
    '今回はウェブを検索しませんでした'
  ],
  // The service said the model does not exist or cannot be used (app-owned).
  aiErrorUnsupported: [
    '服务表示这个连接不能使用所选模型。请换一个模型。',
    'The service cannot use the chosen model for this connection. Choose another model.',
    'この接続では選んだモデルを使えないとサービスが返しました。別のモデルを選んでください。'
  ],
  aiErrorNetwork: [
    '无法连接到服务。请检查网络连接。',
    'The service could not be reached. Check the network connection.',
    'サービスに接続できませんでした。ネットワーク接続を確認してください。'
  ],
  aiErrorUnavailable: [
    '服务繁忙或暂时不可用。请稍后再试。',
    'The service is busy or temporarily unavailable. Try again later.',
    'サービスが混み合っているか、一時的に利用できません。しばらくしてからお試しください。'
  ],
  aiErrorFailed: [
    '没有完成，请重试。',
    'That did not complete. Try again.',
    '完了しませんでした。もう一度お試しください。'
  ],
  aiMode: ['连接方式', 'Connect via', '接続方法'],
  aiModeChatgpt: ['ChatGPT 账户', 'ChatGPT account', 'ChatGPT アカウント'],
  aiCurrentMode: ['当前连接方式', 'Selected connection method', '選択中の接続方式'],
  aiSwitchModeTitle: [
    '切换 AI 连接方式？',
    'Switch AI connection?',
    'AI の接続方式を切り替えますか？'
  ],
  aiSwitchModeDescription: [
    '切换会停止助手正在生成的回答。',
    'Switching will stop the reply the assistant is generating.',
    '切り替えると、アシスタントが生成中の回答が停止します。'
  ],
  aiSwitchModeConfirm: ['切换连接方式', 'Switch connection', '接続方式を切り替える'],
  aiCheckConnection: ['检查连接', 'Check connection', '接続を確認'],
  aiCheckOk: [
    '密钥已通过模型目录验证。',
    'Key verified against the model catalog.',
    'モデル一覧でキーを確認しました。'
  ],
  aiApiCheck: ['检查', 'Check', '確認'],
  aiApiKeys: ['API 密钥', 'API keys', 'API キー'],
  aiApiRemoveKeyTitle: [
    '删除本机保存的密钥？',
    'Remove the saved key from this computer?',
    'この端末に保存したキーを削除しますか？'
  ],
  aiApiRemoveKeyDescription: [
    '删除后，需要重新输入 {service} 的密钥才能使用该服务。',
    'To use {service} again, you will need to enter its key.',
    '{service} を再度使うには、キーを入力し直してください。'
  ],
  aiApiEnable: ['启用此 API', 'Enable this API', 'この API を有効にする'],
  aiApiSwitchProvider: ['切换 API 服务', 'Switch API provider', 'API サービスを切り替え'],
  assistantApiProvider: ['API 服务', 'API provider', 'API サービス'],
  aiProviderOpenai: ['ChatGPT API', 'ChatGPT API', 'ChatGPT API'],
  aiProviderAnthropic: ['Claude API', 'Claude API', 'Claude API'],
  aiProviderGemini: ['Gemini API', 'Gemini API', 'Gemini API'],
  aiEffort: ['推理强度', 'Reasoning', '推論の強さ'],
  aiEffortNone: ['关闭', 'None', 'なし'],
  aiEffortMinimal: ['最少', 'Minimal', '最小'],
  aiEffortLow: ['轻量', 'Light', '軽め'],
  aiEffortMedium: ['中等', 'Medium', '標準'],
  aiEffortHigh: ['深入', 'High', '高め'],
  aiEffortXhigh: ['极深', 'Extra high', '最高'],
  aiEffortMax: ['最大', 'Max', '最大'],
  aiEffortUltra: ['超强', 'Ultra', 'ウルトラ'],
  aiDefault: ['（默认）', '(Default)', '（既定）'],
  aiErrorRefused: [
    '服务拒绝回答这条请求。',
    'The service declined this request.',
    'サービスがこのリクエストへの回答を拒否しました。'
  ],
  aiErrorInvalid: [
    '服务没有接受这个请求。请换一个模型或缩短消息。',
    'The service did not accept this request. Try another model or a shorter message.',
    'サービスがこのリクエストを受け付けませんでした。別のモデルを試すか、メッセージを短くしてください。'
  ],
  // The app itself refused the call (not the service).
  aiErrorLocalInvalid: [
    '应用无法发出这个请求。请再试一次。',
    'The app could not make this request. Try again.',
    'アプリがこのリクエストを送れませんでした。もう一度お試しください。'
  ],
  aiErrorKeyFormat: [
    '密钥格式不正确，请检查是否复制完整。',
    'The key format is not valid. Check that the whole key was copied.',
    'キーの形式が正しくありません。キー全体をコピーしたか確認してください。'
  ]
} as const satisfies Record<string, readonly [string, string, string]>

export type MessageKey = keyof typeof messages
