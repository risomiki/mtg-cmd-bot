# Forge カスタム差分（`forge-ext/`）

`forge/` ディレクトリ自体は巨大なためリポジトリに含めず、本ディレクトリに **最小フックのパッチとカスタムパッケージ** のみを格納しています。

## 構成
- `forge-commit.txt`: ベースにしている `Card-Forge/forge` のコミットハッシュ
- `commander-hooks.patch`: 既存 Forge ファイル 5 件への最小フック（+102 / -1 行）
- `overlay/forge-ai/src/main/java/forge/ai/commander/*.java`: Bot 性格・脅威評価・盤面スナップショット・JSON ロガー本体

## 適用方法（Windows / Linux 共通）
```bash
node scripts/apply_forge_ext.mjs --forge-dir forge
```

## 差分を更新したときの手順
`forge/` 内の Java コードを編集・ビルド確認したあと、以下で `forge-ext/` を更新して Commit & Push すると、GitHub Actions (`build-forge-bundle.yml`) が自動で `forge-bundle-latest` Release を再ビルドします。

```powershell
Copy-Item -Path forge\forge-ai\src\main\java\forge\ai\commander\*.java -Destination forge-ext\overlay\forge-ai\src\main\java\forge\ai\commander\ -Force
git -C forge diff --binary --output="..\forge-ext\commander-hooks.patch"
```
