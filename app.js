"use strict";

// 曲のデータ。サイトはリポジトリ名の下に置かれるので、先頭を / にせず、このページからの相対で指す
const DATA_URL = "./songs.json";
const SCHEMA_VERSION = 1;

// 開いたままのページ（配信画面に映したままの表示など）でも新しい内容が出るよう、データを読み直す間隔
const RELOAD_INTERVAL_MS = 60000;

// ルーレットの演出：曲名を何回切り替えるか、最初の切り替えの間隔、切り替えるたびに間隔を何倍にするか
const SPIN_STEP_COUNT = 18;
const SPIN_FIRST_DELAY_MS = 50;
const SPIN_DELAY_GROWTH = 1.15;

// 習熟度の決まった文字と、画面に出す名前・並べ替えの順（大きいほど歌える）
const PROFICIENCIES = {
    canSing: { label: "歌える", rank: 5 },
    almostCanSing: { label: "歌えそう", rank: 4 },
    average: { label: "いまいち", rank: 3 },
    stillLearning: { label: "まだまだ", rank: 2 },
    training: { label: "特訓中", rank: 1 },
    homework: { label: "宿題", rank: 0 },
};

// 並べ替えのできる列。startsDescending の列は、最初に押したときに大きい順（歌える順・回数の多い順）になる
const COLUMNS = {
    title: { isText: true, startsDescending: false, value: (song) => song.title },
    artist: { isText: true, startsDescending: false, value: (song) => song.artist },
    note: { isText: true, startsDescending: false, value: (song) => song.note },
    proficiency: { isText: false, startsDescending: true, value: (song) => PROFICIENCIES[song.proficiency].rank },
    singCount: { isText: false, startsDescending: true, value: (song) => song.singCount },
};

// カタカナ（ァ〜ヶ、ヽヾ）と、同じ並びのひらがなとの文字コードの差
const KATAKANA_PATTERN = /[ァ-ヶヽヾ]/g;
const KATAKANA_TO_HIRAGANA_OFFSET = 0x60;

const TEXT_COLLATOR = new Intl.Collator("ja", { sensitivity: "base", numeric: true });
const DATE_FORMAT = new Intl.DateTimeFormat("ja-JP", { dateStyle: "medium", timeStyle: "short" });

const elements = {
    summary: document.getElementById("summary"),
    loadMessage: document.getElementById("load-message"),
    rouletteForm: document.getElementById("roulette-form"),
    conditionNever: document.getElementById("condition-never"),
    conditionSearch: document.getElementById("condition-search"),
    conditionProficiencies: Array.from(document.querySelectorAll('input[name="proficiency"]')),
    conditionMin: document.getElementById("condition-min"),
    conditionMax: document.getElementById("condition-max"),
    spinButton: document.getElementById("spin-button"),
    candidateCount: document.getElementById("candidate-count"),
    rouletteResult: document.getElementById("roulette-result"),
    resultPlaceholder: document.getElementById("result-placeholder"),
    resultSong: document.getElementById("result-song"),
    resultTitle: document.getElementById("result-title"),
    resultArtist: document.getElementById("result-artist"),
    resultNote: document.getElementById("result-note"),
    resultProficiency: document.getElementById("result-proficiency"),
    resultCount: document.getElementById("result-count"),
    search: document.getElementById("search"),
    listCount: document.getElementById("list-count"),
    headers: Array.from(document.querySelectorAll(".songs th[data-key]")),
    songRows: document.getElementById("song-rows"),
    emptyMessage: document.getElementById("empty-message"),
};

const state = {
    // songs.json の順のままの曲。並べ替えを解除したらこの順に戻す
    songs: [],
    updatedAt: null,
    hasData: false,
    sortKey: null,
    isSortDescending: false,
    isSpinning: false,
};

// ---- データの読み込み ----

// 中身を確かめて、画面で使う形にする。1つでもおかしければ全体を使わない（一部だけ出すと、壊れているのに気づきにくい）
function parseData(data) {
    if (data === null || typeof data !== "object" || data.schemaVersion !== SCHEMA_VERSION) {
        throw new Error("対応していない形式のデータです。");
    }
    if (typeof data.updatedAt !== "string" || Number.isNaN(Date.parse(data.updatedAt)) || !Array.isArray(data.songs)) {
        throw new Error("データの形式が正しくありません。");
    }

    const songs = data.songs.map((song, index) => {
        const isValid = song !== null
            && typeof song === "object"
            && typeof song.title === "string"
            && typeof song.artist === "string"
            && typeof song.note === "string"
            && Object.hasOwn(PROFICIENCIES, song.proficiency)
            && Number.isInteger(song.singCount)
            && song.singCount >= 0;
        if (!isValid) {
            throw new Error("曲のデータの値が正しくありません。");
        }
        return {
            index,
            title: song.title,
            artist: song.artist,
            note: song.note,
            proficiency: song.proficiency,
            singCount: song.singCount,
            searchText: normalizeForSearch(`${song.title}\n${song.artist}\n${song.note}`),
        };
    });
    return { updatedAt: data.updatedAt, songs };
}

// 検索で打ちやすいよう、全角と半角・大文字と小文字・ひらがなとカタカナの違いをなくした文字にする
function normalizeForSearch(text) {
    return text
        .normalize("NFKC")
        .toLowerCase()
        .replace(KATAKANA_PATTERN, (character) => String.fromCharCode(character.charCodeAt(0) - KATAKANA_TO_HIRAGANA_OFFSET));
}

async function fetchData() {
    const response = await fetch(DATA_URL, { cache: "no-store" });
    if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
    }
    return parseData(await response.json());
}

// 読み終わってから次の読み直しを予約するので、読み込みが重なって古い内容で上書きされることはない
async function refreshData() {
    try {
        const data = await fetchData();
        if (!state.hasData || data.updatedAt !== state.updatedAt) {
            state.songs = data.songs;
            state.updatedAt = data.updatedAt;
            state.hasData = true;
            renderSummary();
            renderList();
            updateRouletteState();
        }
        showLoadMessage("");
    } catch (error) {
        console.error(error);
        if (state.hasData) {
            showLoadMessage("最新のデータを確認できませんでした。表示しているのは、前に読み込んだ内容です。");
        } else {
            elements.summary.textContent = "";
            showLoadMessage("曲のデータを読み込めませんでした。時間をおいて、ページを読み込み直してください。");
        }
    } finally {
        window.setTimeout(refreshData, RELOAD_INTERVAL_MS);
    }
}

function showLoadMessage(message) {
    elements.loadMessage.textContent = message;
    elements.loadMessage.hidden = message === "";
}

function renderSummary() {
    const updated = DATE_FORMAT.format(new Date(state.updatedAt));
    elements.summary.textContent = `全 ${state.songs.length} 曲 ・ 最終更新 ${updated}`;
}

// ---- 一覧 ----

// 検索欄の文字を、探す言葉に分ける。スペースで区切り、引用符で囲んだところはスペースを含めて1つの言葉にする。
// スマホで自動で入る向きのある引用符（“ ”）も同じ扱いにする（全角の ＂ は normalizeForSearch で " になる）。
// 打つたびに絞り込むので、閉じていない引用符は入力の途中とみなし、最後までを1つの言葉にする。
// 頭に - を付けた言葉（引用符で囲んだかたまりにも付けられる）は、含む曲を外す言葉にする。
// スマホで入ることのあるマイナス記号（−）も - と同じ扱いにする（全角の － は normalizeForSearch で - になる）。
// - は言葉の頭にあるときだけ意味を持ち、言葉の途中の - はただの文字。- だけのときは入力の途中とみなして何もしない
function parseSearchTerms(text) {
    const normalized = normalizeForSearch(text).replace(/[“”„]/g, "\"").replace(/−/g, "-");
    const terms = { includes: [], excludes: [] };
    for (const match of normalized.matchAll(/(-?)(?:"([^"]*)"?|([^\s"-][^\s"]*))/g)) {
        const term = (match[2] ?? match[3]).trim();
        if (term === "") {
            continue;
        }
        if (match[1] === "-") {
            terms.excludes.push(term);
        } else {
            terms.includes.push(term);
        }
    }
    return terms;
}

// 一覧の検索に合う曲。ふつうの言葉のどれか1つでも含み、外す言葉をどれも含まない曲を出す。
// ふつうの言葉が無ければ、外す言葉だけで絞る。検索欄が空ならすべて。
// ルーレットの「一覧の検索で絞り込んだ曲だけ」もこれを使い、一覧と同じ曲から選ぶ
function findSearchMatches() {
    const { includes, excludes } = parseSearchTerms(elements.search.value);
    if (includes.length === 0 && excludes.length === 0) {
        return state.songs;
    }
    return state.songs.filter((song) =>
        (includes.length === 0 || includes.some((term) => song.searchText.includes(term)))
        && !excludes.some((term) => song.searchText.includes(term)));
}

function getVisibleSongs() {
    const matched = findSearchMatches();
    if (state.sortKey === null) {
        return matched;
    }

    const column = COLUMNS[state.sortKey];
    const direction = state.isSortDescending ? -1 : 1;
    return [...matched].sort((a, b) => {
        const valueA = column.value(a);
        const valueB = column.value(b);
        if (column.isText) {
            // 空の値は、昇順でも降順でも後ろに置く
            if ((valueA === "") !== (valueB === "")) {
                return valueA === "" ? 1 : -1;
            }
            const compared = TEXT_COLLATOR.compare(valueA, valueB);
            if (compared !== 0) {
                return compared * direction;
            }
        } else if (valueA !== valueB) {
            return (valueA - valueB) * direction;
        }
        return a.index - b.index;
    });
}

function createCell(className, text) {
    const cell = document.createElement("td");
    cell.className = className;
    cell.textContent = text;
    return cell;
}

function createBadge(proficiency) {
    const badge = document.createElement("span");
    badge.className = "badge";
    badge.dataset.proficiency = proficiency;
    badge.textContent = PROFICIENCIES[proficiency].label;
    return badge;
}

function renderList() {
    const visible = getVisibleSongs();
    const rows = visible.map((song) => {
        const row = document.createElement("tr");
        const proficiencyCell = createCell("column-proficiency", "");
        proficiencyCell.append(createBadge(song.proficiency));
        row.append(
            createCell("column-title", song.title),
            createCell("column-artist", song.artist),
            createCell("column-note", song.note),
            proficiencyCell,
            createCell("column-count", String(song.singCount)),
        );
        return row;
    });
    elements.songRows.replaceChildren(...rows);

    elements.listCount.textContent = visible.length === state.songs.length
        ? `${state.songs.length} 曲`
        : `${state.songs.length} 曲中 ${visible.length} 曲を表示`;

    const emptyMessage = !state.hasData ? ""
        : state.songs.length === 0 ? "まだ曲がありません。"
        : visible.length === 0 ? "検索に合う曲がありません。"
        : "";
    elements.emptyMessage.textContent = emptyMessage;
    elements.emptyMessage.hidden = emptyMessage === "";

    for (const header of elements.headers) {
        const isSorted = header.dataset.key === state.sortKey;
        header.setAttribute("aria-sort", !isSorted ? "none" : state.isSortDescending ? "descending" : "ascending");
    }
}

// 見出しを押すたびに、最初の向き → 逆の向き → 解除（songs.json の順）
function toggleSort(key) {
    const startsDescending = COLUMNS[key].startsDescending;
    if (state.sortKey !== key) {
        state.sortKey = key;
        state.isSortDescending = startsDescending;
    } else if (state.isSortDescending === startsDescending) {
        state.isSortDescending = !startsDescending;
    } else {
        state.sortKey = null;
        state.isSortDescending = false;
    }
    renderList();
}

// ---- ルーレット ----

// 回数の入力を読む。空なら null（制限なし）。0 以上の整数でなければ undefined
function readCount(input) {
    if (input.validity.badInput) {
        return undefined;
    }
    if (input.value.trim() === "") {
        return null;
    }
    const count = Number(input.value);
    return Number.isInteger(count) && count >= 0 ? count : undefined;
}

// 条件を読む。入力がおかしいときは error に理由を入れる
function readConditions() {
    const neverOnly = elements.conditionNever.checked;
    const searchOnly = elements.conditionSearch.checked;
    const proficiencies = elements.conditionProficiencies.filter((input) => input.checked).map((input) => input.value);
    const conditions = { neverOnly, searchOnly, proficiencies, min: null, max: null, error: null };
    // 「歌ったことのない曲だけ」のときは、回数の条件は使わない（欄も押せなくしている）
    if (neverOnly) {
        return conditions;
    }

    conditions.min = readCount(elements.conditionMin);
    conditions.max = readCount(elements.conditionMax);
    if (conditions.min === undefined || conditions.max === undefined) {
        conditions.error = "回数は 0 以上の整数で入れてください。";
    } else if (conditions.min !== null && conditions.max !== null && conditions.min > conditions.max) {
        conditions.error = "「回以上」の数が「回以下」の数より大きくなっています。";
    }
    return conditions;
}

// 条件どうしは「かつ」。習熟度は選んだもののどれかに合えばよく、1つも選んでいなければすべて
function findCandidates(conditions) {
    const songs = conditions.searchOnly ? findSearchMatches() : state.songs;
    return songs.filter((song) => {
        if (conditions.proficiencies.length > 0 && !conditions.proficiencies.includes(song.proficiency)) {
            return false;
        }
        if (conditions.neverOnly) {
            return song.singCount === 0;
        }
        return (conditions.min === null || song.singCount >= conditions.min)
            && (conditions.max === null || song.singCount <= conditions.max);
    });
}

// 条件から候補の数を出して、回せるかどうかをボタンに反映する。
// 当たりは回し始めたときの条件で決まるので、回っている間は条件を変えられなくする
function updateRouletteState() {
    const neverOnly = elements.conditionNever.checked;
    elements.conditionNever.disabled = state.isSpinning;
    elements.conditionSearch.disabled = state.isSpinning;
    for (const input of elements.conditionProficiencies) {
        input.disabled = state.isSpinning;
    }
    elements.conditionMin.disabled = state.isSpinning || neverOnly;
    elements.conditionMax.disabled = state.isSpinning || neverOnly;

    const conditions = readConditions();
    let message = "";
    let canSpin = false;
    if (!state.hasData) {
        message = "";
    } else if (conditions.error !== null) {
        message = conditions.error;
    } else {
        const count = findCandidates(conditions).length;
        canSpin = count > 0;
        const scope = conditions.searchOnly ? "一覧の検索に合う曲から選びます" : "一覧の検索とは関係なく選びます";
        message = canSpin ? `候補 ${count} 曲（${scope}）` : "条件に合う曲がありません。";
    }
    elements.candidateCount.textContent = message;
    elements.candidateCount.classList.toggle("is-error", conditions.error !== null);
    elements.spinButton.disabled = !canSpin || state.isSpinning;
}

function showResult(song, isDecided) {
    elements.resultPlaceholder.hidden = true;
    elements.resultSong.hidden = false;
    elements.resultTitle.textContent = song.title;
    elements.resultArtist.textContent = song.artist;
    elements.resultNote.textContent = song.note;
    elements.resultProficiency.dataset.proficiency = song.proficiency;
    elements.resultProficiency.textContent = PROFICIENCIES[song.proficiency].label;
    elements.resultCount.textContent = `歌った回数 ${song.singCount} 回`;
    elements.rouletteResult.classList.toggle("is-decided", isDecided);
    elements.rouletteResult.classList.toggle("is-spinning", !isDecided);
}

function pickRandom(songs) {
    return songs[Math.floor(Math.random() * songs.length)];
}

// 当たりの曲は最初に決めておき、候補の曲名をだんだんゆっくり切り替えてから当たりを出す
function spin() {
    if (state.isSpinning) {
        return;
    }
    const conditions = readConditions();
    if (conditions.error !== null) {
        return;
    }
    const candidates = findCandidates(conditions);
    if (candidates.length === 0) {
        return;
    }

    const winner = pickRandom(candidates);
    if (candidates.length === 1) {
        showResult(winner, true);
        return;
    }

    state.isSpinning = true;
    updateRouletteState();
    let step = 0;
    let delay = SPIN_FIRST_DELAY_MS;
    const advance = () => {
        step += 1;
        if (step >= SPIN_STEP_COUNT) {
            showResult(winner, true);
            state.isSpinning = false;
            updateRouletteState();
            return;
        }
        showResult(pickRandom(candidates), false);
        delay *= SPIN_DELAY_GROWTH;
        window.setTimeout(advance, delay);
    };
    advance();
}

// ---- 操作の受け口 ----

// ルーレットの候補の数も、検索に合わせて数え直す（「一覧の検索で絞り込んだ曲だけ」のとき変わるため）
elements.search.addEventListener("input", () => {
    renderList();
    updateRouletteState();
});

// 幅に収まらず「…」で省略されたセルにだけ、マウスを乗せたときに全文を出す
elements.songRows.addEventListener("mouseover", (event) => {
    const cell = event.target.closest("td");
    if (cell === null) {
        return;
    }
    if (cell.scrollWidth > cell.clientWidth) {
        cell.title = cell.textContent;
    } else {
        cell.removeAttribute("title");
    }
});

// 行を押すと、その行だけ折り返して全文を出す。もう一度押すと戻る（タッチ操作ではツールチップが出ないため）。
// 一覧を描き直すと、開いた行は閉じた状態に戻る
elements.songRows.addEventListener("click", (event) => {
    // 文字を選ぶためのドラッグでは切り替えない
    const selection = window.getSelection();
    if (selection !== null && selection.toString() !== "") {
        return;
    }
    const row = event.target.closest("tr");
    if (row !== null) {
        row.classList.toggle("is-expanded");
    }
});

for (const header of elements.headers) {
    header.querySelector("button").addEventListener("click", () => toggleSort(header.dataset.key));
}

elements.rouletteForm.addEventListener("input", updateRouletteState);
elements.rouletteForm.addEventListener("submit", (event) => {
    event.preventDefault();
    spin();
});

refreshData();
