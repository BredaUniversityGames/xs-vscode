import * as vscode from 'vscode';
import { SheetEditorSession } from '../editorShared/editorHost';

interface AnimationData {
    image: string;
    columns: number;
    rows: number;
    fps: number;
    imagePadding?: number;
    padding?: number;
    animations: { [name: string]: number[] };
}

export class AnimationEditorProvider implements vscode.CustomTextEditorProvider {
    public static register(context: vscode.ExtensionContext): vscode.Disposable {
        return vscode.window.registerCustomEditorProvider('xs.animationEditor', new AnimationEditorProvider(context), {
            webviewOptions: { retainContextWhenHidden: true }
        });
    }

    constructor(private readonly context: vscode.ExtensionContext) {}

    public async resolveCustomTextEditor(
        document: vscode.TextDocument,
        webviewPanel: vscode.WebviewPanel,
        _token: vscode.CancellationToken
    ): Promise<void> {
        new SheetEditorSession<AnimationData>(this.context, document, webviewPanel, {
            folder: 'animationEditor',
            name: 'animationEditor',
            title: 'xs animation editor',
            defaults: () => ({ image: '', columns: 1, rows: 1, fps: 10, animations: {} }),
            normalize: (raw: any): AnimationData => ({
                ...raw,
                image: typeof raw?.image === 'string' ? raw.image : '',
                columns: Math.max(1, Number(raw?.columns) || 1),
                rows: Math.max(1, Number(raw?.rows) || 1),
                fps: Math.max(1, Number(raw?.fps) || 10),
                animations: raw?.animations && typeof raw.animations === 'object' ? raw.animations : {}
            })
        });
    }
}
