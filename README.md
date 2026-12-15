# PDF Toolbox

ブラウザ内で動くPDF冊子印刷ツールです。PDFのアップロード・サーバー処理はありません。

## 使い方

1. PDFを選択（複数可）。
2. 印刷用紙・開き方向・追加余白・拡大の有無を設定。
3. 表裏のページ順をプレビューで確認し、冊子PDFを生成。
4. 保存または共有・印刷。指定用紙、横向き、両面、短辺とじ、1ページ/面で印刷。

左開き8ページの場合：8|1、2|7、6|3、4|5。右開きでは左右反転。4の倍数にならない場合は末尾に白紙を追加。B4/B5はJIS規格。自動用紙サイズは先頭ページの表示寸法の横2倍です。

## GitHub Pages

Settings → Pages → Build and deployment → Deploy from a branch → main / (root) → Save。

PWA対応。初回オンラインでの読み込みとService Workerによるキャッシュ完了が必要です。iPhoneではSafariの共有メニューから「ホーム画面に追加」。キャッシュがOSにより削除された場合は再度オンラインで開いてください。変更時は sw.js の CACHE バージョンも更新してください。

## 実装

HTML / CSS / JavaScript、pdf-lib 1.17.1（固定バージョン、初回のみCDNから取得してキャッシュ）。ページ内容はラスタライズせず埋め込みます。ページ番号によるプレビューと、生成後の実PDF表示に対応。暗号化PDFは非対応。注釈、フォーム、リンク、特殊なPDFの描画は完全に維持されない場合があります。大容量PDFではメモリ制限があります。

- index.html: UI
- style.css: レスポンシブスタイル
- booklet.js: 面付けとUI処理
- sw.js: オフラインキャッシュ
- manifest.webmanifest / icon.svg: PWA情報

依存ライブラリ: https://github.com/Hopding/pdf-lib (MIT)
