# MTG-Vault × MtgCmdBot 統合ガイド（案A: パブリック実行エンジン連携）

本ドキュメントは、**`MtgCmdBot`（公開 GitHub リポジトリ / Forge 実行エンジン）** と **`MTG-Vault`（Next.js + Supabase + Vercel）** を疎結合に連携する手順をまとめたものです。

---

## アーキテクチャ概要

```text
MTG-Vault (Vercel)
  ├─ POST /api/sim/jobs   → Supabase sim_jobs (status='queued') 作成
  │                       → GitHub workflow_dispatch API (run-sim.yml, job_id) 起動
  └─ GET  /api/sim/jobs   → 進捗・summary_json・Signed URL（リプレイ JSON）取得

GitHub Actions (MtgCmdBot / Public Repo)
  ├─ build-forge-bundle.yml → Forge カスタム JAR + 最小リソースを Release に保存
  └─ run-sim.yml            → Release キャッシュを展開
                            → node scripts/run_cloud_job.mjs で実行
                            → Supabase Storage (sim-artifacts) に結果アップロード
                            → sim_jobs.status = 'completed'
```

### パブリックリポジトリでの安全性ポイント
- `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` は **GitHub Actions Secrets** のみに保存。
- `scripts/run_cloud_job.mjs` は **デッキ内容・カード一覧・生対戦ログを Actions stdout に一切出力しません**（ジョブID・試合進捗・スコアのみ）。
- `.gitignore` で `forge/`・`logs/*`・`reports/*`・`viewer/replays/*`・`.env*` を除外済み。
- Supabase の `sim-artifacts` バケットは **非公開（`public = false`）** で、パス先頭の `<user_id>/` を RLS で検証。

---

## Phase 1：MtgCmdBot を GitHub へ公開＆ビルドバンドル作成

### 1. リポジトリ作成と初回 Push
GitHub 上で **パブリックリポジトリ**（例: `risomiki/mtg-cmd-bot`）を作成し、以下を実行します。

> ⚠️ **注意**: `decks/` 配下の `.dck` に公開したくない個人デッキがある場合は、Push 前に除外（または `.gitignore` に追記）してください。

```powershell
git init
git branch -M main
git add .
git status   # logs/, reports/, viewer/replays/, forge/ が入っていないことを確認
git commit -m "Initial commit: MtgCmdBot cloud worker and Forge overlay"
git remote add origin https://github.com/<YOUR_USER>/<YOUR_REPO>.git
git push -u origin main
```

### 2. GitHub Secrets 登録
リポジトリの **Settings → Secrets and variables → Actions** に以下を登録します。

| Secret 名 | 値 |
| :--- | :--- |
| `SUPABASE_URL` | MTG-Vault と同じ Supabase Project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase Service Role Key |

### 3. 初回 Forge バンドルビルド
1. Push すると `.github/workflows/build-forge-bundle.yml` が自動起動（または Actions タブから手動実行）。
2. 完了後、GitHub Releases に **`forge-bundle-latest`** タグ（`forge-commander-bundle.tar.gz` と `.sha256`）が作成されます。
3. 以後 `run-sim.yml` はこの Release をキャッシュ経由で数秒〜十数秒で展開して実行します。

---

## Phase 2：Supabase マイグレーション適用（MTG-Vault 側）

1. [`doc/integration/017_simulator.sql`](./017_simulator.sql) を MTG-Vault の `supabase/migrations/017_simulator.sql` にコピー。
2. Supabase SQL Editor（または CLI / MCP）で適用。
3. デフォルトで `sim_jobs` の `INSERT` は `public.app_admins`（管理者 email）限定になっています。将来一般ユーザーにも開放する場合は `sim_jobs_insert_admin` ポリシーの `app_admins` 条件を外してください。

---

## Phase 3：MTG-Vault 側の API Route / UI 実装チェックリスト

### 環境変数（MTG-Vault / Vercel）
| 変数名 | 用途 |
| :--- | :--- |
| `GITHUB_SIM_REPO` | 例: `risomiki/mtg-cmd-bot` |
| `GITHUB_SIM_WORKFLOW` | `run-sim.yml` |
| `GITHUB_SIM_TOKEN` | Fine-grained PAT（対象リポの `Actions: Read and write` のみ付与） |

### 最小 `config_json` 契約（`sim_jobs.config_json`）
```json
{
  "batchName": "my_deck_check",
  "format": "commander",
  "games": 4,
  "bracket": 2,
  "timeoutSec": 180,
  "rotateSeats": true,
  "seed": null,
  "replayGameIndex": 1,
  "saveRawLog": false,
  "seats": [
    {
      "seat": 1,
      "bot": "cautious",
      "name": "アリス",
      "deckFileName": "my_deck",
      "deckContent": "[metadata]\nName=My Deck\n[Commander]\n1 ...\n[Main]\n..."
    },
    {
      "seat": 2,
      "bot": "hunter",
      "name": "ボブ",
      "presetFile": "Calling_All_Angels.dck"
    },
    {
      "seat": 3,
      "bot": "avenger",
      "name": "ケンジ",
      "presetFile": "Reign_of_Dragons.dck"
    },
    {
      "seat": 4,
      "bot": "calm",
      "name": "ミナ",
      "presetFile": "Tramplesaurus_Rex.dck"
    }
  ]
}
```

### API Route 起動例（Next.js）
```ts
await fetch(
  `https://api.github.com/repos/${process.env.GITHUB_SIM_REPO}/actions/workflows/${process.env.GITHUB_SIM_WORKFLOW}/dispatches`,
  {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${process.env.GITHUB_SIM_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      ref: "main",
      inputs: { job_id: insertedJob.id },
    }),
  }
);
```

### 画面統合
- **`/decks/[id]`**: 「Bot 対戦テスト」ボタンで自デッキを Seat 1 にセットして `/simulator` へ遷移。
- **`/simulator`**: ジョブ投入・進捗ポーリング（`status`, `progress_done / progress_total`）・分析レポート・観戦ビューワー（俯瞰ボード含む）を React コンポーネント化。
- **カード名・画像・日本語オラクル**: Forge のテキスト辞書ではなく MTG-Vault 既存の `public.card_catalog` を直接参照。
