# MtgCmdBot

MTG統率者戦（Commander）自律Bot育成・観戦システム（設計書: [doc/mtg_bot.md](doc/mtg_bot.md)）

## ディレクトリ構成

```text
MtgCmdBot/
├── config/     # ブラケット評価基準・Game Changers監視リスト（brackets.json）
├── doc/        # 設計書・仕様ドキュメント
├── forge/      # Forge ソースコード（Card-Forge/forge、独立Git管理）
├── decks/      # シミュレーション用 統率者戦デッキ（.dck）
├── profiles/   # Bot 性格パラメータ・プリセット JSON（+ history/ 世代管理）
├── logs/       # シミュレーション出力ログ・構造化 JSON ログ（Git管理対象外）
├── reports/    # バッチ集計レポート・ブラケット評価・LLM用プロンプト
├── scripts/    # ビルド・実行・集計・パラメータ育成スクリプト
└── viewer/     # ブラウザ観戦ビューワー（フェーズ4〜）
```

## 開発環境

- **JDK**: Eclipse Temurin 17 (`JAVA_HOME`)
- **Maven**: Apache Maven 3.9.9
- **ベースエンジン**: Forge (`forge/` に配置、`forge.ai.commander` パッケージで拡張)

## Bot 性格プリセット（`profiles/*.json`）

| ID | 名前 | 特徴 |
|---|---|---|
| `cautious` | 慎重派 | 守りを固めつつ目立ちにくさ重視で展開を抑え、脅威を見極める |
| `hunter` | 最強ハンター | 盤面のトップ（魔王）を優先的に狙い撃つ |
| `avenger` | 復讐鬼 | 自分を攻撃・妨害してきた相手を執拗に報復する |
| `chaotic` | 気まぐれ | ランダム性が高く予測不能なターゲット選定と攻めを行う |
| `calm` | 冷静 | 脅威度・ヘイト管理・協調のバランスを冷静に取る |

## 使い方

### 1. Forge のビルド（`forge-gui-desktop` および依存モジュール）

```powershell
.\scripts\build_forge.ps1
```

コード改造後に checkstyle を省いて高速ビルドする場合:

```powershell
.\scripts\build_forge.ps1 -SkipCheckstyle
```

### 2. 4人統率者戦 AI シミュレーションの実行（構造化 JSON ログ出力付き）

```powershell
# デフォルトの4デッキ × 4性格（cautious, hunter, avenger, calm）で1試合実行
.\scripts\run_sim.ps1

# 試合数・シード・Bot性格を指定して実行（logs/ に .log と .json を出力）
.\scripts\run_sim.ps1 -Games 3 -Seed 42 -Bots cautious,hunter,avenger,chaotic

# 生ログを軽量化しつつ構造化 JSON のみフル取得
.\scripts\run_sim.ps1 -Games 10 -Quiet
```

### 3. バッチ実行＆ブラケット2評価・育成レポート生成（フェーズ3）

```powershell
# 10試合を自動実行し、ブラケット2評価・Bot診断・デッキ分析・LLMプロンプトを一括生成
.\scripts\run_batch.ps1 -Games 10 -Seed 1000

# 席順バイアスを打ち消して12試合（4ローテーション×3試合）実行
.\scripts\run_batch.ps1 -Games 12 -Seed 1000 -RotateSeats

# 既存ログだけ再集計する場合
node .\scripts\analyze_batch.mjs --bracket 2 --out .\reports\custom logs\batch.json

# 生成された（またはLLMが出力した）パラメータ改善パッチのプレビュー＆適用
node .\scripts\apply_tuning.mjs .\reports\<batchName>\bot_tuning_patch.json --dry-run
node .\scripts\apply_tuning.mjs .\reports\<batchName>\bot_tuning_patch.json

# 変更を前の世代へ戻す場合
node .\scripts\apply_tuning.mjs --rollback <YYYYMMDD_HHMMSS>
```

### 4. 観戦リプレイ生成＆ブラウザ観戦ビューワー（フェーズ4）

```powershell
# 試合ログから観戦リプレイJSON＋1回呼び出し用LLMプロンプトを生成
node .\scripts\generate_spectator.mjs logs\phase3_baseline_10games.json --game 2 --name my_match

# （任意）Gemini / OpenAI API へ1回だけ投げて実況・心の声・テーブルトークを自動付与
# $env:GEMINI_API_KEY = "..."
node .\scripts\generate_spectator.mjs logs\phase3_baseline_10games.json --game 2 --mode gemini

# （任意）外部LLMで生成した実況JSONをリプレイへ統合
node .\scripts\generate_spectator.mjs --merge commentary.json --target viewer\replays\my_match.json

# ローカル観戦ビューワーを起動（http://127.0.0.1:4173 をブラウザで開く）
node .\scripts\start_viewer.mjs
```
