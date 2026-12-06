#!/usr/bin/env python3
"""Build the English starter deck as an AnkiDroid-compatible .apkg.

It reuses the exact note types (fields, card templates, CSS and the tap-to-expand
JavaScript) of the user's Japanese N1 sample deck, so both decks behave identically.

Usage: python3 make_en_deck.py <jp_collection.anki2> <out.apkg>
"""
import hashlib, json, re, shutil, sqlite3, sys, tempfile, time, zipfile, os

JP_DB, OUT = sys.argv[1], sys.argv[2]

# ----------------------------------------------------------------- content ---
# word: (key, word, ipa, pos, zh, note, example_with_[w:form], example_zh)
VOCAB = [
 ("achieve","achieve","/əˈtʃiːv/","動詞 v.","達成；完成；實現","achieve a goal／achieve success。名詞是 achievement。","She worked hard to [w:achieve] her goal.","她努力工作以達成目標。"),
 ("benefit","benefit","/ˈbenɪfɪt/","名詞 n.","好處；益處","the benefits of exercise。也能當動詞，表示「對…有益」。","Regular exercise has many [w:benefits].","規律運動有很多好處。"),
 ("challenge","challenge","/ˈtʃælɪndʒ/","名詞 n.","挑戰","face a challenge／a big challenge。","Learning a new language is a big [w:challenge].","學一種新語言是很大的挑戰。"),
 ("comfortable","comfortable","/ˈkʌmftərbəl/","形容詞 adj.","舒適的；自在的","feel comfortable。反義詞 uncomfortable。","This sofa is really [w:comfortable].","這張沙發真的很舒服。"),
 ("community","community","/kəˈmjuːnəti/","名詞 n.","社區；社群","a local community／community center。","Our [w:community] is very friendly.","我們的社區很友善。"),
 ("confident","confident","/ˈkɑːnfɪdənt/","形容詞 adj.","有自信的；有把握的","be confident about／in sth。名詞是 confidence。","I feel [w:confident] about the interview.","我對這次面試很有信心。"),
 ("consider","consider","/kənˈsɪdər/","動詞 v.","考慮；認為","consider ＋ V-ing（考慮做某事）。","Please [w:consider] my offer carefully.","請仔細考慮我的提議。"),
 ("create","create","/kriˈeɪt/","動詞 v.","創造；製造","形容詞 creative，名詞 creation。","He wants to [w:create] a new game.","他想創造一款新遊戲。"),
 ("decision","decision","/dɪˈsɪʒən/","名詞 n.","決定","make a decision。動詞是 decide。","It was a difficult [w:decision].","那是一個艱難的決定。"),
 ("develop","develop","/dɪˈveləp/","動詞 v.","發展；開發；養成","develop a habit／develop an app。","The company will [w:develop] a new app.","公司將開發一款新 App。"),
 ("environment","environment","/ɪnˈvaɪrənmənt/","名詞 n.","環境","protect the environment。","We should protect the [w:environment].","我們應該保護環境。"),
 ("experience","experience","/ɪkˈspɪriəns/","名詞 n.","經驗；經歷","work experience。指「經驗」時不可數；指「一次經歷」時可數。","She has a lot of work [w:experience].","她有很多工作經驗。"),
 ("favorite","favorite","/ˈfeɪvərɪt/","形容詞 adj.","最喜愛的","favorite food。英式拼法是 favourite。","Pizza is my [w:favorite] food.","披薩是我最愛的食物。"),
 ("improve","improve","/ɪmˈpruːv/","動詞 v.","改善；進步","improve your English。名詞是 improvement。","I want to [w:improve] my English.","我想讓我的英文進步。"),
 ("include","include","/ɪnˈkluːd/","動詞 v.","包括；包含","The price includes tax.","The price [w:includes] breakfast.","價格包含早餐。"),
 ("increase","increase","/ɪnˈkriːs/","動詞 v.","增加；上升","當名詞時重音在前：an increase /ˈɪnkriːs/。","Prices continue to [w:increase].","物價持續上漲。"),
 ("interest","interest","/ˈɪntrəst/","名詞 n.","興趣；利息","show interest in sth／be interested in。","She has an [w:interest] in music.","她對音樂有興趣。"),
 ("knowledge","knowledge","/ˈnɑːlɪdʒ/","名詞 n.","知識","不可數名詞，不加 s。","Reading gives you [w:knowledge].","閱讀帶給你知識。"),
 ("language","language","/ˈlæŋɡwɪdʒ/","名詞 n.","語言","a foreign language／body language。","How many [w:languages] do you speak?","你會說幾種語言？"),
 ("memory","memory","/ˈmeməri/","名詞 n.","記憶；回憶","a good memory／childhood memories。","I have a good [w:memory] for faces.","我很會記人的臉。"),
 ("opportunity","opportunity","/ˌɑːpərˈtuːnəti/","名詞 n.","機會","a great opportunity。口語常用 chance。","This is a great [w:opportunity].","這是個很好的機會。"),
 ("popular","popular","/ˈpɑːpjələr/","形容詞 adj.","受歡迎的；流行的","popular with young people。","This song is very [w:popular].","這首歌很受歡迎。"),
 ("possible","possible","/ˈpɑːsəbəl/","形容詞 adj.","可能的","as soon as possible（ASAP）。反義詞 impossible。","Is it [w:possible] to change my seat?","可以換座位嗎？"),
 ("probably","probably","/ˈprɑːbəbli/","副詞 adv.","大概；很可能","把握度比 maybe 高。","It will [w:probably] rain tomorrow.","明天很可能會下雨。"),
 ("problem","problem","/ˈprɑːbləm/","名詞 n.","問題","No problem.（沒問題／不客氣）。","We have a small [w:problem].","我們有個小問題。"),
 ("produce","produce","/prəˈduːs/","動詞 v.","生產；製作","名詞 produce /ˈproʊduːs/ 指農產品。","This factory [w:produces] cars.","這間工廠生產汽車。"),
 ("realize","realize","/ˈriːəlaɪz/","動詞 v.","意識到；發現","英式拼法是 realise。","I suddenly [w:realized] I had lost my keys.","我突然發現鑰匙不見了。"),
 ("receive","receive","/rɪˈsiːv/","動詞 v.","收到；接到","拼字口訣：i before e, except after c。","I [w:received] your email yesterday.","我昨天收到你的郵件了。"),
 ("recognize","recognize","/ˈrekəɡnaɪz/","動詞 v.","認出；認得","recognize a face／voice。","I didn't [w:recognize] you with short hair.","你剪了短髮，我沒認出你。"),
 ("relationship","relationship","/rɪˈleɪʃənʃɪp/","名詞 n.","關係","a good relationship with sb。","They have a good [w:relationship].","他們的關係很好。"),
 ("responsible","responsible","/rɪˈspɑːnsəbəl/","形容詞 adj.","負責任的","be responsible for sth（對…負責）。","He is [w:responsible] for the project.","他負責這個專案。"),
 ("schedule","schedule","/ˈskedʒuːl/","名詞 n.","行程表；時間表","on schedule（準時）／behind schedule（落後）。","My [w:schedule] is full this week.","我這週的行程排滿了。"),
 ("similar","similar","/ˈsɪmələr/","形容詞 adj.","相似的","be similar to sth。","Our phones are [w:similar].","我們的手機很像。"),
 ("situation","situation","/ˌsɪtʃuˈeɪʃən/","名詞 n.","情況；處境","in a difficult situation。","The [w:situation] is getting better.","情況正在好轉。"),
 ("suggest","suggest","/səɡˈdʒest/","動詞 v.","建議","suggest ＋ V-ing（建議做某事）。","I [w:suggest] taking a taxi.","我建議搭計程車。"),
 ("understand","understand","/ˌʌndərˈstænd/","動詞 v.","理解；明白","過去式 understood。","Do you [w:understand] the question?","你懂這個問題嗎？"),
 ("unique","unique","/juˈniːk/","形容詞 adj.","獨特的；獨一無二的","unique 本身就是「唯一」，通常不加 very。","Every snowflake is [w:unique].","每片雪花都獨一無二。"),
 ("available","available","/əˈveɪləbəl/","形容詞 adj.","可用的；有空的","Is this seat available?（這位子有人嗎？）","Is this seat [w:available]?","這個位子有人坐嗎？"),
 ("avoid","avoid","/əˈvɔɪd/","動詞 v.","避免；躲開","avoid ＋ V-ing（避免做某事）。","Try to [w:avoid] fast food.","盡量避免吃速食。"),
 ("believe","believe","/bɪˈliːv/","動詞 v.","相信","believe sb（相信某人說的話）／believe in sb（信任某人）。","I don't [w:believe] him.","我不相信他。"),
]

# grammar: key -> dict. Examples use [g:..] highlight and [W:shown|wordkey] tappable words.
GRAMMAR = {
 "usedto": dict(pattern="used to ＋ V", level="A2", connect="used to ＋ 動詞原形",
   meaning="以前常常…；過去曾經…",
   explain="表示過去的習慣或狀態，而且暗示『現在已經不是這樣了』。",
   tip="否定與疑問用 didn't use to／Did you use to…（沒有 d）。",
   contrast=[("would","只能表示過去的動作習慣，不能用在狀態上（× I would live here）。"),("be used to ＋ V-ing","意思完全不同，是『習慣於』。")],
   ex=[("I [g:used to] play the piano when I was young.","我小時候常彈鋼琴。"),("There [g:used to] be a cinema on this street.","這條街以前有一間電影院。")]),
 "beusedto": dict(pattern="be used to ＋ V-ing", level="B1", connect="be used to ＋ 名詞／V-ing",
   meaning="習慣於…",
   explain="表示『已經適應、不再覺得奇怪』。這裡的 to 是介系詞，所以後面接名詞或 V-ing。be 換成 get／become 表示『逐漸習慣』。",
   tip="get used to ＝ 逐漸習慣（過程）；be used to ＝ 已經習慣（狀態）。",
   contrast=[("used to ＋ V","以前常常（過去的習慣），to 後面接動詞原形。")],
   ex=[("I am [g:used to] getting up early.","我習慣早起了。"),("She is not [g:used to] the cold weather.","她不習慣寒冷的天氣。")]),
 "tooto": dict(pattern="too … to ＋ V", level="A2", connect="too ＋ 形容詞／副詞 ＋ to ＋ 動詞原形",
   meaning="太…而無法…",
   explain="表示程度過頭，導致做不到。句子裡沒有 not，但意思是否定的。",
   tip="想加主詞用 for：too heavy for me to lift。",
   contrast=[("so … that","so tired that I can't walk：that 後面是完整子句；too…to 較簡短。")],
   ex=[("The box is [g:too] heavy [g:to] lift.","這個箱子重到抬不動。"),("He was [g:too] tired [g:to] talk.","他累到說不出話。")]),
 "enoughto": dict(pattern="… enough to ＋ V", level="A2", connect="形容詞／副詞 ＋ enough ＋ to ＋ 動詞原形",
   meaning="足夠…可以…",
   explain="enough 放在形容詞或副詞的『後面』；如果修飾名詞，則放在名詞前面（enough money）。",
   tip="× enough tall → ✓ tall enough。",
   contrast=[("too … to","方向相反：too 是太過頭而做不到，enough 是夠了所以做得到。")],
   ex=[("She is old [g:enough to] drive.","她已經夠大可以開車了。"),("The room is big [g:enough to] hold fifty people.","這個房間大到能容納五十人。")]),
 "hadbetter": dict(pattern="had better ＋ V", level="A2", connect="had better ＋ 動詞原形",
   meaning="最好…（不然會有麻煩）",
   explain="用來給強烈的建議或警告，暗示如果不照做，可能會有不好的後果。形式雖是 had，但指的是現在或未來。",
   tip="否定把 not 放在 better 後面：had better not go。口語常縮寫成 'd better。",
   contrast=[("should","語氣比較溫和，沒有『不然會…』的警告感。")],
   ex=[("You [g:had better] see a doctor.","你最好去看醫生。"),("We [g:had better not] be late.","我們最好不要遲到。"),("You [g:had better] [W:avoid|avoid] spicy food.","你最好避免辛辣的食物。")]),
 "wouldrather": dict(pattern="would rather ＋ V（than ＋ V）", level="B1", connect="would rather ＋ 動詞原形（＋ than ＋ 動詞原形）",
   meaning="寧願…（也不要…）",
   explain="表示個人的偏好或選擇。would rather 和 than 後面的動詞都用原形。",
   tip="縮寫成 I'd rather。問對方：Would you rather…?",
   contrast=[("prefer to","prefer A to B／prefer to V：比較正式，句型不同。")],
   ex=[("I [g:would rather] stay home [g:than] go out.","我寧願待在家也不想出門。"),("[g:Would] you [g:rather] have tea or coffee?","你想喝茶還是咖啡？")]),
 "havebeening": dict(pattern="have been ＋ V-ing", level="B1", connect="have／has been ＋ 動詞-ing",
   meaning="（從過去到現在）一直在…",
   explain="現在完成進行式。強調動作從過去開始、持續到現在，常強調『持續了多久』，常和 for、since 一起用。",
   tip="for ＋ 一段時間；since ＋ 起點。",
   contrast=[("am／is doing","現在進行式，只說『現在正在做』，不強調從過去持續到現在。")],
   ex=[("I [g:have been studying] English for three years.","我學英文學了三年。"),("It [g:has been raining] since morning.","從早上就一直在下雨。"),("She [g:has been] [W:developing|develop] a new app.","她一直在開發一款新 App。")]),
 "firstcond": dict(pattern="If ＋ 現在式, will ＋ V", level="A2", connect="If ＋ 主詞 ＋ 現在式, 主詞 ＋ will ＋ 動詞原形",
   meaning="如果…，就會…",
   explain="第一類條件句，談未來『有可能發生』的事。if 子句用現在式，不用 will。",
   tip="× If it will rain → ✓ If it rains。if 子句放前面時，後面要加逗號。",
   contrast=[("If ＋ 過去式, would ＋ V","第二類條件句，用在與現實相反或不太可能的事（If I were rich…）。")],
   ex=[("[g:If] it rains tomorrow, we [g:will] stay home.","如果明天下雨，我們就待在家。"),("[g:If] you study hard, you [g:will] pass.","只要你用功，就會及格。"),("[g:If] you [W:improve|improve] your English, you [g:will] find a better job.","如果你的英文進步，就會找到更好的工作。")]),
 "although": dict(pattern="although／though", level="B1", connect="Although ＋ 完整子句, 主要子句",
   meaning="雖然…但是…",
   explain="引導讓步子句。中文會說『雖然…但是…』，英文只能用一個連接詞，不能同時用 although 和 but。",
   tip="× Although it was cold, but I went out → ✓ Although it was cold, I went out。",
   contrast=[("but","but 連接兩個對等的句子；although 引導的是從屬子句。"),("however","however 是副詞，前面要用句號或分號隔開。")],
   ex=[("[g:Although] it was raining, we went for a walk.","雖然在下雨，我們還是去散步。"),("[g:Though] he is young, he is very smart.","他雖然年輕，卻很聰明。"),("[g:Although] the test was hard, I [W:achieved|achieve] a good score.","雖然考試很難，我還是考出好成績。")]),
 "sothat": dict(pattern="so … that …", level="B1", connect="so ＋ 形容詞／副詞 ＋ that ＋ 子句",
   meaning="如此…以致於…",
   explain="表示結果。that 後面是完整子句，說明因為程度太高而產生的結果。",
   tip="修飾名詞時用 such：such a nice day that…。口語常省略 that。",
   contrast=[("too … to","too…to 後面接動詞原形；so…that 後面接完整子句。")],
   ex=[("The movie was [g:so] boring [g:that] I fell asleep.","那部電影無聊到我睡著了。"),("She spoke [g:so] fast [g:that] nobody understood her.","她說得太快，沒人聽得懂。")]),
}

# sentence cards: (marked sentence, plain text, zh, [grammar keys], [word keys])
SENTENCES = [
 ("When I was a child, I [G:used to|usedto] play in the river.","When I was a child, I used to play in the river.","小時候我常在河裡玩。",["usedto"],[]),
 ("After living abroad for years, he [G:is used to|beusedto] speaking English.","After living abroad for years, he is used to speaking English.","在國外住了多年後，他已經習慣說英文了。",["beusedto"],[]),
 ("I was [G:too nervous to|tooto] speak in front of everyone.","I was too nervous to speak in front of everyone.","我緊張到無法在大家面前說話。",["tooto"],[]),
 ("He is [G:tall enough to|enoughto] reach the top shelf.","He is tall enough to reach the top shelf.","他夠高，構得到最上層的架子。",["enoughto"],[]),
 ("You [G:had better|hadbetter] leave now, or you will miss the train.","You had better leave now, or you will miss the train.","你最好現在就走，不然會趕不上火車。",["hadbetter"],[]),
 ("I [G:would rather|wouldrather] stay home than go to the party.","I would rather stay home than go to the party.","我寧願待在家，也不想去派對。",["wouldrather"],[]),
 ("She [G:has been working|havebeening] here since she graduated.","She has been working here since she graduated.","她從畢業後就一直在這裡工作。",["havebeening"],[]),
 ("[G:If it rains tomorrow|firstcond], we will cancel the picnic.","If it rains tomorrow, we will cancel the picnic.","如果明天下雨，我們就取消野餐。",["firstcond"],[]),
 ("[G:Although|although] the test was hard, he [W:achieved|achieve] a high score.","Although the test was hard, he achieved a high score.","雖然考試很難，他還是拿到高分。",["although"],["achieve"]),
 ("The soup was [G:so hot that|sothat] I couldn't eat it.","The soup was so hot that I couldn't eat it.","那碗湯燙到我沒辦法喝。",["sothat"],[]),
]

# ---------------------------------------------------------------- helpers ---
V = {v[0]: v for v in VOCAB}

def render_markup(s, tappable=True):
    """[g:x] [w:x] highlight; [G:x|key] [W:x|key] tappable (or plain highlight if tappable=False)."""
    keys = []
    def sub(m):
        kind, text, key = m.group(1), m.group(2), m.group(3)
        cls = "g" if kind.lower() == "g" else "w"
        if kind.islower() or not tappable:
            return f'<span class="tk {cls} hl">{text}</span>'
        pre = "g_" if cls == "g" else "w_"
        keys.append(pre + key)
        return f'<span class="tk {cls}" onclick="EN.open(\'{pre}{key}\')">{text}</span>'
    out = re.sub(r"\[([gwGW]):([^\]|]+)(?:\|([^\]]+))?\]", sub, s)
    return out, keys

def example_div(en, zh, tappable=True):
    html, keys = render_markup(en, tappable)
    return (f'<div class="ex"><div class="ja">{html}</div>'
            f'<details><summary>翻譯</summary><div class="zh">{zh}</div></details></div>'), keys

def plain_example_div(en, zh):
    html, _ = render_markup(en, tappable=False)
    return f'<div class="ex"><div class="ja">{html}</div><div class="zh">{zh}</div></div>'

def word_sub(key):
    k, w, ipa, pos, zh, note, ex, exzh = V[key]
    return (f'<div id="s_w_{k}"><div class="ph"><span class="big">{w}</span><span class="rd">{ipa}</span>'
            f'<span class="pos">{pos}</span></div><div class="mn">{zh}</div><div class="note">{note}</div>'
            f'<div class="sub">例句</div>{plain_example_div(ex, exzh)}</div>')

def contrast_html(items):
    lis = "".join(f"<li><b>{a}</b>：{b}</li>" for a, b in items)
    return f'<div class="sub">易混淆</div><ul class="ct">{lis}</ul>'

def grammar_sub(key):
    g = GRAMMAR[key]
    h = (f'<div id="s_g_{key}"><div class="ph"><span class="big">{g["pattern"]}</span><span class="pos">{g["level"]}</span></div>'
         f'<div class="mn">{g["meaning"]}</div><div class="cn"><b>接續</b>　{g["connect"]}</div>'
         f'<div class="exp">{g["explain"]}</div>')
    if g.get("tip"):
        h += f'<div class="tip">💡 {g["tip"]}</div>'
    h += contrast_html(g["contrast"])
    h += '<div class="sub">例句</div>' + "".join(plain_example_div(e, z) for e, z in g["ex"][:2]) + "</div>"
    return h

def strip_html(s):
    return re.sub(r"<[^>]+>", "", s)

def csum(s):
    return int(hashlib.sha1(strip_html(s).encode("utf-8")).hexdigest()[:8], 16)

def guid(key):
    alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
    d = hashlib.sha1(("ankilite-en:" + key).encode()).digest()
    return "".join(alphabet[b % 62] for b in d[:10])

# ------------------------------------------------------------------ build ---
tmp = tempfile.mkdtemp()
dbp = os.path.join(tmp, "collection.anki2")
shutil.copy(JP_DB, dbp)
con = sqlite3.connect(dbp)
cur = con.cursor()

jp_models = json.loads(cur.execute("select models from col").fetchone()[0])
jp_decks = json.loads(cur.execute("select decks from col").fetchone()[0])
jp_conf = json.loads(cur.execute("select conf from col").fetchone()[0])

now = int(time.time())
DECK_ID = 1736000000100
MID = {"vocab": 1736000001, "grammar": 1736000002, "sentence": 1736000003}
OLD = {"vocab": "1735000001", "grammar": "1735000002", "sentence": "1735000003"}

def convert(text):
    text = text.replace("N1", "EN").replace("ja_JP", "en_US")
    text = text.replace('"Noto Sans JP","Hiragino Sans","Yu Gothic","Noto Sans TC",sans-serif',
                        '-apple-system,"Segoe UI","Helvetica Neue","Noto Sans TC",sans-serif')
    return text

models = {}
for kind in ("vocab", "grammar", "sentence"):
    m = json.loads(json.dumps(jp_models[OLD[kind]]))
    m["id"] = MID[kind]
    m["did"] = DECK_ID
    m["mod"] = now
    m["usn"] = -1
    m["css"] = convert(m["css"])
    for t in m["tmpls"]:
        t["qfmt"] = convert(t["qfmt"])
        t["afmt"] = convert(t["afmt"])
        t["name"] = convert(t["name"])
    m["name"] = convert(m["name"])
    models[str(MID[kind])] = m

decks = {
    "1": jp_decks["1"],
    str(DECK_ID): dict(jp_decks[[k for k in jp_decks if k != "1"][0]], id=DECK_ID, name="EN::入門範例", mod=now, usn=-1),
}
jp_conf.update(activeDecks=[DECK_ID], curDeck=DECK_ID, curModel=str(MID["vocab"]))

for t in ("notes", "cards", "revlog", "graves"):
    cur.execute(f"DELETE FROM {t}")

notes = []   # (key, mid, tags, [fields])
for k, w, ipa, pos, zh, note, ex, exzh in VOCAB:
    exhtml, _ = example_div(ex, exzh, tappable=False)
    notes.append((f"w_{k}", MID["vocab"], " EN vocab ", [w, ipa, pos, zh, note, exhtml, "", f"w_{k}"]))

for key, g in GRAMMAR.items():
    ex_html, tap = "", []
    for e, z in g["ex"]:
        h, ks = example_div(e, z, tappable=True)
        ex_html += h
        tap += ks
    store = "".join(word_sub(k[2:]) for k in dict.fromkeys(tap))
    notes.append((f"g_{key}", MID["grammar"], " EN grammar ",
                  [g["pattern"], g["level"], g["connect"], g["meaning"], g["explain"], g.get("tip", ""),
                   contrast_html(g["contrast"]), ex_html, store, f"g_{key}"]))

for i, (marked, text, zh, gks, wks) in enumerate(SENTENCES, 1):
    sent, _ = render_markup(marked, tappable=True)
    points = ""
    for gk in gks:
        g = GRAMMAR[gk]
        points += (f'<div class="pt"><span class="tk g " onclick="EN.open(\'g_{gk}\')">{g["pattern"]}</span>　{g["meaning"]}</div>')
    for wk in wks:
        v = V[wk]
        points += (f'<div class="pt"><span class="tk w " onclick="EN.open(\'w_{wk}\')">{v[1]}</span>　{v[4]}</div>')
    store = "".join(grammar_sub(k) for k in gks) + "".join(word_sub(k) for k in wks)
    notes.append((f"s{i:02d}", MID["sentence"], " EN sentence ", [sent, text, "", zh, points, store, f"s{i:02d}"]))

base = now * 1000
due = 1
for i, (key, mid, tags, flds) in enumerate(notes, 1):
    nid, cid = base + i * 2, base + i * 2 + 1
    model = models[str(mid)]
    sortf = model["sortf"]
    cur.execute("INSERT INTO notes (id,guid,mid,mod,usn,tags,flds,sfld,csum,flags,data) VALUES (?,?,?,?,?,?,?,?,?,0,'')",
                (nid, guid(key), mid, now, -1, tags, "\x1f".join(flds), strip_html(flds[sortf]), csum(flds[0])))
    cur.execute("INSERT INTO cards (id,nid,did,ord,mod,usn,type,queue,due,ivl,factor,reps,lapses,left,odue,odid,flags,data) "
                "VALUES (?,?,?,0,?,-1,0,0,?,0,0,0,0,0,0,0,0,'')", (cid, nid, DECK_ID, now, due))
    due += 1
jp_conf["nextPos"] = due

cur.execute("UPDATE col SET models=?, decks=?, conf=?, mod=?, scm=?",
            (json.dumps(models), json.dumps(decks), json.dumps(jp_conf), now * 1000, now * 1000))
con.commit()
con.execute("VACUUM")
con.close()

with zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED) as z:
    z.write(dbp, "collection.anki2")
    z.writestr("media", "{}")
print(f"wrote {OUT}: {len(notes)} notes "
      f"({len(VOCAB)} vocab, {len(GRAMMAR)} grammar, {len(SENTENCES)} sentences)")
