import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';

/**
 * Shared host-side plumbing for the xs sprite sheet editors (sprite + animation).
 *
 * The webview owns all UI. The host:
 *  - builds a CSP-locked HTML shell that loads the shared kit + editor script
 *  - hands the parsed document to the webview once it reports `ready`
 *  - writes edits back to the TextDocument (so VS Code undo/redo/dirty state just work)
 *  - forwards external document changes (undo, git checkout, manual edits) to the webview
 *  - resolves `[game]/...` image paths to webview URIs and reloads when the image changes on disk
 */

export interface SheetEditorConfig<T extends { image: string }> {
    /** Folder under src/ holding `<name>Webview.js` / `<name>Webview.css` */
    folder: string;
    /** Base file name of the webview script/style, e.g. `spriteEditor` */
    name: string;
    title: string;
    defaults: () => T;
    /** Fill in missing fields so the webview can rely on the shape */
    normalize: (raw: any) => T;
}

export function getNonce(): string {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let out = '';
    for (let i = 0; i < 32; i++) {
        out += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return out;
}

/** Walks up from the document looking for project.json (the xs game root). */
export function findProjectRoot(documentUri: vscode.Uri): string | undefined {
    const wsFolder = vscode.workspace.getWorkspaceFolder(documentUri);
    const stop = wsFolder?.uri.fsPath;
    let dir = path.dirname(documentUri.fsPath);
    for (let i = 0; i < 32; i++) {
        if (fs.existsSync(path.join(dir, 'project.json'))) {
            return dir;
        }
        if (stop && path.resolve(dir) === path.resolve(stop)) {
            break;
        }
        const parent = path.dirname(dir);
        if (parent === dir) {
            break;
        }
        dir = parent;
    }
    return stop ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

/** Resolves an image path as written in the file to an absolute path on disk. */
export function resolveImagePath(documentUri: vscode.Uri, imagePath: string): string | undefined {
    if (!imagePath) {
        return undefined;
    }
    const root = findProjectRoot(documentUri);
    const game = imagePath.match(/^\[game\][\\/](.*)$/);
    if (game) {
        return root ? path.join(root, game[1]) : undefined;
    }
    if (path.isAbsolute(imagePath)) {
        return imagePath;
    }
    const candidates = [
        path.join(path.dirname(documentUri.fsPath), imagePath),
        root ? path.join(root, imagePath) : undefined,
        vscode.workspace.workspaceFolders?.[0] ? path.join(vscode.workspace.workspaceFolders[0].uri.fsPath, imagePath) : undefined
    ].filter((c): c is string => !!c);
    return candidates.find(c => fs.existsSync(c)) ?? candidates[0];
}

/** Converts an absolute image path into the `[game]/...` form the engine expects. */
export function toGamePath(documentUri: vscode.Uri, fsPath: string): string {
    const root = findProjectRoot(documentUri);
    if (root) {
        const rel = path.relative(root, fsPath);
        if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
            return '[game]/' + rel.replace(/\\/g, '/');
        }
    }
    return path.relative(path.dirname(documentUri.fsPath), fsPath).replace(/\\/g, '/');
}

export class SheetEditorSession<T extends { image: string }> {
    private data: T;
    /** Texts we wrote that VS Code has not echoed back yet, oldest first. */
    private readonly pendingWrites: string[] = [];
    private writeQueue: Promise<void> = Promise.resolve();
    private imageWatcher: vscode.FileSystemWatcher | undefined;
    private watchedImage: string | undefined;
    private readonly disposables: vscode.Disposable[] = [];

    constructor(
        private readonly context: vscode.ExtensionContext,
        private readonly document: vscode.TextDocument,
        private readonly panel: vscode.WebviewPanel,
        private readonly config: SheetEditorConfig<T>,
        /** Editor-specific messages; return true when handled */
        private readonly onMessage?: (message: any, session: SheetEditorSession<T>) => Promise<boolean> | boolean
    ) {
        this.data = this.parse(document.getText(), true);

        const roots = [
            vscode.Uri.joinPath(context.extensionUri, 'src'),
            vscode.Uri.joinPath(context.extensionUri, 'node_modules', '@vscode', 'codicons', 'dist'),
            vscode.Uri.file(path.dirname(document.uri.fsPath)),
            ...(vscode.workspace.workspaceFolders ?? []).map(f => f.uri)
        ];
        const projectRoot = findProjectRoot(document.uri);
        if (projectRoot) {
            roots.push(vscode.Uri.file(projectRoot));
        }

        panel.webview.options = { enableScripts: true, localResourceRoots: roots };
        panel.webview.html = this.buildHtml();

        this.disposables.push(
            panel.webview.onDidReceiveMessage(m => this.handleMessage(m)),
            vscode.workspace.onDidChangeTextDocument(e => {
                if (e.document.uri.toString() !== document.uri.toString() || e.contentChanges.length === 0) {
                    return;
                }
                const text = e.document.getText();
                const own = this.pendingWrites.indexOf(text);
                if (own >= 0) {
                    // our own edit echoing back (drop it and anything older)
                    this.pendingWrites.splice(0, own + 1);
                    return;
                }
                try {
                    if (text.trim().length > 0) {
                        this.data = this.config.normalize(JSON.parse(text));
                        this.post({ type: 'dataChanged', data: this.data });
                    }
                } catch {
                    // mid-edit invalid JSON in a text editor: ignore until it parses again
                }
            })
        );

        panel.onDidDispose(() => {
            this.disposables.forEach(d => d.dispose());
            this.imageWatcher?.dispose();
        });
    }

    get current(): T {
        return this.data;
    }

    post(message: any): Thenable<boolean> {
        return this.panel.webview.postMessage(message);
    }

    private parse(text: string, notify: boolean): T {
        if (text.trim().length === 0) {
            return this.config.defaults();
        }
        try {
            return this.config.normalize(JSON.parse(text));
        } catch {
            if (notify) {
                vscode.window.showErrorMessage(`Could not parse ${path.basename(this.document.uri.fsPath)} as JSON. Showing an empty sheet; saving will overwrite the file.`);
            }
            return this.config.defaults();
        }
    }

    /** Writes are queued so they apply in order and each echo can be recognised. */
    private write(data: T): Promise<void> {
        this.data = data;
        this.writeQueue = this.writeQueue.then(async () => {
            const text = JSON.stringify(data, null, 2);
            if (text === this.document.getText()) {
                return;
            }
            this.pendingWrites.push(text);
            const edit = new vscode.WorkspaceEdit();
            edit.replace(
                this.document.uri,
                new vscode.Range(this.document.positionAt(0), this.document.positionAt(this.document.getText().length)),
                text
            );
            const ok = await vscode.workspace.applyEdit(edit);
            if (!ok) {
                const i = this.pendingWrites.indexOf(text);
                if (i >= 0) {
                    this.pendingWrites.splice(i, 1);
                }
            }
        }).catch(() => undefined);
        return this.writeQueue;
    }

    private async handleMessage(message: any) {
        if (this.onMessage && await this.onMessage(message, this)) {
            return;
        }
        switch (message.type) {
            case 'ready':
                this.post({
                    type: 'init',
                    data: this.data,
                    fileName: path.basename(this.document.uri.fsPath)
                });
                break;
            case 'update':
                await this.write(message.data);
                break;
            case 'resolveImage':
                this.resolveImage(message.path);
                break;
            case 'browse':
                await this.browseImage();
                break;
            case 'revealImage': {
                const p = resolveImagePath(this.document.uri, this.data.image);
                if (p && fs.existsSync(p)) {
                    vscode.commands.executeCommand('revealInExplorer', vscode.Uri.file(p));
                }
                break;
            }
            case 'showError':
                vscode.window.showErrorMessage(message.message);
                break;
            case 'showInfo':
                vscode.window.showInformationMessage(message.message);
                break;
        }
    }

    private resolveImage(imagePath: string) {
        const full = resolveImagePath(this.document.uri, imagePath);
        if (!full || !fs.existsSync(full)) {
            this.post({ type: 'imageUri', path: imagePath, error: full ? `Image not found: ${full}` : 'No image set' });
            return;
        }
        this.watchImage(full, imagePath);
        const uri = this.panel.webview.asWebviewUri(vscode.Uri.file(full));
        const stamp = fs.statSync(full).mtimeMs;
        this.post({ type: 'imageUri', path: imagePath, uri: `${uri.toString()}?v=${stamp}` });
    }

    private watchImage(full: string, imagePath: string) {
        if (this.watchedImage === full) {
            return;
        }
        this.imageWatcher?.dispose();
        this.watchedImage = full;
        this.imageWatcher = vscode.workspace.createFileSystemWatcher(
            new vscode.RelativePattern(vscode.Uri.file(path.dirname(full)), path.basename(full))
        );
        const reload = () => this.resolveImage(this.data.image || imagePath);
        this.imageWatcher.onDidChange(reload);
        this.imageWatcher.onDidCreate(reload);
    }

    private async browseImage() {
        const files = await vscode.workspace.findFiles('**/*.{png,jpg,jpeg,bmp,gif,tga}', '**/node_modules/**', 2000);
        const root = findProjectRoot(this.document.uri);
        type Item = vscode.QuickPickItem & { fsPath?: string; pick?: boolean };
        const items: Item[] = files
            .map(uri => {
                const rel = root ? path.relative(root, uri.fsPath) : vscode.workspace.asRelativePath(uri);
                return {
                    label: path.basename(uri.fsPath),
                    description: path.dirname(rel) === '.' ? '' : path.dirname(rel).replace(/\\/g, '/'),
                    iconPath: new vscode.ThemeIcon('file-media'),
                    fsPath: uri.fsPath
                };
            })
            .sort((a, b) => (a.description + '/' + a.label).localeCompare(b.description + '/' + b.label));
        items.unshift(
            { label: '$(folder-opened) Browse file system…', pick: true, alwaysShow: true },
            { label: '', kind: vscode.QuickPickItemKind.Separator }
        );

        const selected = await vscode.window.showQuickPick(items, {
            placeHolder: 'Choose the sprite sheet image',
            matchOnDescription: true
        });
        if (!selected) {
            return;
        }
        let fsPath = selected.fsPath;
        if (selected.pick) {
            const picked = await vscode.window.showOpenDialog({
                canSelectMany: false,
                defaultUri: vscode.Uri.file(root ?? path.dirname(this.document.uri.fsPath)),
                filters: { Images: ['png', 'jpg', 'jpeg', 'bmp', 'gif', 'tga'] }
            });
            fsPath = picked?.[0]?.fsPath;
        }
        if (fsPath) {
            this.post({ type: 'imageSelected', path: toGamePath(this.document.uri, fsPath) });
        }
    }

    private buildHtml(): string {
        const webview = this.panel.webview;
        const nonce = getNonce();
        const ext = this.context.extensionUri;
        const asUri = (...segments: string[]) => webview.asWebviewUri(vscode.Uri.joinPath(ext, ...segments));
        const codicons = asUri('node_modules', '@vscode', 'codicons', 'dist', 'codicon.css');
        const shellCss = asUri('src', 'editorShared', 'sheetEditorKit.css');
        const shellJs = asUri('src', 'editorShared', 'sheetEditorKit.js');
        const css = asUri('src', this.config.folder, `${this.config.name}Webview.css`);
        const js = asUri('src', this.config.folder, `${this.config.name}Webview.js`);
        const csp = [
            `default-src 'none'`,
            `img-src ${webview.cspSource} blob: data:`,
            `style-src ${webview.cspSource} 'unsafe-inline'`,
            `font-src ${webview.cspSource}`,
            `script-src 'nonce-${nonce}'`
        ].join('; ');

        return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="${csp}">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <link rel="stylesheet" href="${codicons}">
    <link rel="stylesheet" href="${shellCss}">
    <link rel="stylesheet" href="${css}">
    <title>${this.config.title}</title>
</head>
<body>
    <div id="app" class="sheet-editor"></div>
    <script nonce="${nonce}" src="${shellJs}"></script>
    <script nonce="${nonce}" src="${js}"></script>
</body>
</html>`;
    }
}
