import * as vscode from 'vscode';
import { exec } from 'child_process';
import { promisify } from 'util';
import * as path from 'path';

const execAsync = promisify(exec);

export function activate(context: vscode.ExtensionContext) {
    const provider = new BeforeAfterProvider();
    context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider('beforeafter-version', provider));

    const stateManager = new StateManager();

    let showBefore = vscode.commands.registerCommand('beforeafter.showBefore', async () => {
        const editor = vscode.window.activeTextEditor;
        if (!editor) return;

        const doc = editor.document;
        if (doc.uri.scheme !== 'file') return;

        const selection = editor.selection;
        const visibleRanges = editor.visibleRanges;

        const repoRoot = await getRepoRoot(doc.uri);
        if (!repoRoot) {
            vscode.window.showErrorMessage('BeforeAfter: Not inside a Git repository.');
            return;
        }

        const relativePath = path.relative(repoRoot, doc.uri.fsPath);
        const virtualUri = vscode.Uri.parse(`beforeafter-version:${doc.uri.path}?path=${encodeURIComponent(relativePath)}&root=${encodeURIComponent(repoRoot)}&original=${encodeURIComponent(doc.uri.toString())}`);

        stateManager.saveState(doc.uri.toString(), { selection, visibleRanges });

        await vscode.window.showTextDocument(virtualUri, { preview: true, viewColumn: editor.viewColumn });
        vscode.commands.executeCommand('setContext', 'beforeafter.isViewingBefore', true);
    });

    let showAfter = vscode.commands.registerCommand('beforeafter.showAfter', async () => {
        const editor = vscode.window.activeTextEditor;
        if (!editor) return;

        let originalUriString: string | undefined;
        if (editor.document.uri.scheme === 'beforeafter-version') {
            const query = new URLSearchParams(editor.document.uri.query);
            originalUriString = query.get('original') || undefined;
        }

        if (!originalUriString) {
            // Fallback if context is lost or we are in a file but somehow triggered
            vscode.commands.executeCommand('setContext', 'beforeafter.isViewingBefore', false);
            return;
        }

        const originalUri = vscode.Uri.parse(originalUriString);
        const state = stateManager.getState(originalUriString);

        await vscode.window.showTextDocument(originalUri, { preview: true, viewColumn: editor.viewColumn });
        
        const newEditor = vscode.window.activeTextEditor;
        if (newEditor && state) {
            newEditor.selection = state.selection;
            newEditor.revealRange(state.visibleRanges[0]);
        }

        vscode.commands.executeCommand('setContext', 'beforeafter.isViewingBefore', false);
    });

    context.subscriptions.push(showBefore, showAfter);

    // Listen for tab changes to update context
    vscode.window.onDidChangeActiveTextEditor(editor => {
        const isBefore = editor?.document.uri.scheme === 'beforeafter-version';
        vscode.commands.executeCommand('setContext', 'beforeafter.isViewingBefore', isBefore);
    }, null, context.subscriptions);
}

async function getRepoRoot(uri: vscode.Uri): Promise<string | undefined> {
    try {
        const { stdout } = await execAsync('git rev-parse --show-toplevel', { cwd: path.dirname(uri.fsPath) });
        return stdout.trim();
    } catch {
        return undefined;
    }
}

class BeforeAfterProvider implements vscode.TextDocumentContentProvider {
    async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
        const query = new URLSearchParams(uri.query);
        const relativePath = query.get('path');
        const repoRoot = query.get('root');

        if (!relativePath || !repoRoot) return 'Error: Incomplete URI (missing path or root)';

        try {
            // Using HEAD:path to get the last committed version
            // We use normalized path for Git
            const gitPath = relativePath.replace(/\\/g, '/');
            const { stdout } = await execAsync(`git show HEAD:"${gitPath}"`, { cwd: repoRoot });
            return stdout;
        } catch (e: any) {
            if (e.message.includes('exists on disk, but not in \'HEAD\'')) {
                return 'Error: File is not tracked by Git (new file).';
            }
            return `Error fetching version from Git: ${e.message}`;
        }
    }
}

class StateManager {
    private states = new Map<string, { selection: vscode.Selection, visibleRanges: readonly vscode.Range[] }>();

    saveState(uri: string, state: { selection: vscode.Selection, visibleRanges: readonly vscode.Range[] }) {
        this.states.set(uri, state);
    }

    getState(uri: string) {
        return this.states.get(uri);
    }
}

export function deactivate() {}
