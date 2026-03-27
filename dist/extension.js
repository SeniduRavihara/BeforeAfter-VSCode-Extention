"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.deactivate = exports.activate = void 0;
const vscode = require("vscode");
const child_process_1 = require("child_process");
const util_1 = require("util");
const path = require("path");
const execAsync = (0, util_1.promisify)(child_process_1.exec);
function activate(context) {
    const stateManager = new StateManager();
    let showBefore = vscode.commands.registerCommand('beforeafter.showBefore', async () => {
        const editor = vscode.window.activeTextEditor;
        if (!editor || editor.document.uri.scheme !== 'file')
            return;
        const doc = editor.document;
        const repoRoot = await getRepoRoot(doc.uri);
        if (!repoRoot) {
            vscode.window.showErrorMessage('BeforeAfter: Not inside a Git repository.');
            return;
        }
        const relativePath = path.relative(repoRoot, doc.uri.fsPath).replace(/\\/g, '/');
        try {
            // 1. Get HEAD content
            const { stdout: headContent } = await execAsync(`git show HEAD:"${relativePath}"`, { cwd: repoRoot });
            // 2. Save current state (Content + UI)
            stateManager.saveState(doc.uri.toString(), {
                content: doc.getText(),
                selection: editor.selection,
                visibleRanges: editor.visibleRanges
            });
            // 3. Update file on disk (This triggers the browser reload!)
            const encoder = new TextEncoder();
            await vscode.workspace.fs.writeFile(doc.uri, encoder.encode(headContent));
            // 4. Update UI Context
            vscode.commands.executeCommand('setContext', 'beforeafter.isViewingBefore', true);
            vscode.window.setStatusBarMessage('Viewing "Before" (HEAD) - Disk Modified', 3000);
        }
        catch (e) {
            vscode.window.showErrorMessage(`BeforeAfter Error: ${e.message}`);
        }
    });
    let showAfter = vscode.commands.registerCommand('beforeafter.showAfter', async () => {
        const editor = vscode.window.activeTextEditor;
        if (!editor || editor.document.uri.scheme !== 'file')
            return;
        const doc = editor.document;
        const state = stateManager.getState(doc.uri.toString());
        if (!state) {
            vscode.window.showErrorMessage('BeforeAfter: No "After" state saved.');
            vscode.commands.executeCommand('setContext', 'beforeafter.isViewingBefore', false);
            return;
        }
        try {
            // 1. Restore the original content to disk
            const encoder = new TextEncoder();
            await vscode.workspace.fs.writeFile(doc.uri, encoder.encode(state.content));
            // 2. Restore UI state (Cursor/Scroll)
            editor.selection = state.selection;
            editor.revealRange(state.visibleRanges[0]);
            // 3. Clear state and context
            stateManager.clearState(doc.uri.toString());
            vscode.commands.executeCommand('setContext', 'beforeafter.isViewingBefore', false);
            vscode.window.setStatusBarMessage('Restored "After" (Local Changes)', 3000);
        }
        catch (e) {
            vscode.window.showErrorMessage(`BeforeAfter Error: ${e.message}`);
        }
    });
    let showAllBefore = vscode.commands.registerCommand('beforeafter.showAllBefore', async () => {
        const editor = vscode.window.activeTextEditor;
        if (!editor || editor.document.uri.scheme !== 'file')
            return;
        const repoRoot = await getRepoRoot(editor.document.uri);
        if (!repoRoot) {
            vscode.window.showErrorMessage('BeforeAfter: Not inside a Git repository.');
            return;
        }
        try {
            // 1. Get List of all changed files (staged or unstaged)
            const { stdout } = await execAsync('git status --porcelain', { cwd: repoRoot });
            if (!stdout.trim()) {
                vscode.window.setStatusBarMessage('BeforeAfter: No uncommitted changes found.', 3000);
                return;
            }
            const files = stdout.split('\n').filter(l => l.trim()).map(line => {
                const status = line.slice(0, 2);
                const relPath = line.slice(3).trim();
                return { status, relPath, uri: vscode.Uri.file(path.join(repoRoot, relPath)) };
            });
            const snapshot = {};
            // 2. Snapshot current content (use open editors if available, otherwise read disk)
            for (const file of files) {
                // Check if file is open in an editor
                const openDoc = vscode.workspace.textDocuments.find(d => d.uri.fsPath === file.uri.fsPath);
                snapshot[file.uri.toString()] = openDoc ? openDoc.getText() : (await vscode.workspace.fs.readFile(file.uri)).toString();
            }
            stateManager.saveBulkState(repoRoot, snapshot);
            // 3. Revert all files to HEAD
            await execAsync('git checkout HEAD -- .', { cwd: repoRoot });
            // For new files (untracked), they won't be moved by checkout, so we need to move them 
            // but for simplicity, let's just focus on tracked changes for now. 
            // If the user wants to see "Before", newly created files should ideally be gone.
            vscode.commands.executeCommand('setContext', 'beforeafter.isViewingAllBefore', true);
            vscode.window.setStatusBarMessage('Viewing "Before" (Full Project) - Repo Reverted', 4000);
        }
        catch (e) {
            vscode.window.showErrorMessage(`BeforeAfter Bulk Error: ${e.message}`);
        }
    });
    let showAllAfter = vscode.commands.registerCommand('beforeafter.showAllAfter', async () => {
        const editor = vscode.window.activeTextEditor;
        if (!editor || editor.document.uri.scheme !== 'file')
            return;
        const repoRoot = await getRepoRoot(editor.document.uri);
        if (!repoRoot)
            return;
        const snapshot = stateManager.getBulkState(repoRoot);
        if (!snapshot) {
            vscode.window.showErrorMessage('BeforeAfter: No project snapshot found.');
            vscode.commands.executeCommand('setContext', 'beforeafter.isViewingAllBefore', false);
            return;
        }
        try {
            const encoder = new TextEncoder();
            for (const [uriStr, content] of Object.entries(snapshot)) {
                await vscode.workspace.fs.writeFile(vscode.Uri.parse(uriStr), encoder.encode(content));
            }
            stateManager.clearBulkState(repoRoot);
            vscode.commands.executeCommand('setContext', 'beforeafter.isViewingAllBefore', false);
            vscode.window.setStatusBarMessage('Restored "After" (Entire Project)', 4000);
        }
        catch (e) {
            vscode.window.showErrorMessage(`BeforeAfter Bulk Restore Error: ${e.message}`);
        }
    });
    context.subscriptions.push(showBefore, showAfter, showAllBefore, showAllAfter);
}
exports.activate = activate;
async function getRepoRoot(uri) {
    try {
        const { stdout } = await execAsync('git rev-parse --show-toplevel', { cwd: path.dirname(uri.fsPath) });
        return stdout.trim();
    }
    catch {
        return undefined;
    }
}
class StateManager {
    constructor() {
        this.states = new Map();
        this.bulkStates = new Map();
    }
    saveState(uri, state) {
        this.states.set(uri, state);
    }
    getState(uri) {
        return this.states.get(uri);
    }
    clearState(uri) {
        this.states.delete(uri);
    }
    saveBulkState(repoRoot, snapshot) {
        this.bulkStates.set(repoRoot, snapshot);
    }
    getBulkState(repoRoot) {
        return this.bulkStates.get(repoRoot);
    }
    clearBulkState(repoRoot) {
        this.bulkStates.delete(repoRoot);
    }
}
function deactivate() { }
exports.deactivate = deactivate;
//# sourceMappingURL=extension.js.map