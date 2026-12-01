import * as vscode from 'vscode';
import { SheetEditorSession } from '../editorShared/editorHost';

interface SpriteRect {
    x: number;
    y: number;
    width: number;
    height: number;
}

interface SpriteData {
    image: string;
    sprites: { [name: string]: SpriteRect };
}

export class SpriteEditorProvider implements vscode.CustomTextEditorProvider {
    public static register(context: vscode.ExtensionContext): vscode.Disposable {
        return vscode.window.registerCustomEditorProvider('xs.spriteEditor', new SpriteEditorProvider(context), {
            webviewOptions: { retainContextWhenHidden: true }
        });
    }

    constructor(private readonly context: vscode.ExtensionContext) {}

    public async resolveCustomTextEditor(
        document: vscode.TextDocument,
        webviewPanel: vscode.WebviewPanel,
        _token: vscode.CancellationToken
    ): Promise<void> {
        new SheetEditorSession<SpriteData>(this.context, document, webviewPanel, {
            folder: 'spriteEditor',
            name: 'spriteEditor',
            title: 'xs sprite editor',
            defaults: () => ({ image: '', sprites: {} }),
            normalize: (raw: any): SpriteData => ({
                ...raw,
                image: typeof raw?.image === 'string' ? raw.image : '',
                sprites: raw?.sprites && typeof raw.sprites === 'object' ? raw.sprites : {}
            })
        });
    }
}
