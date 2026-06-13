import * as vscode from 'vscode';
import { exec } from 'child_process';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { SinovexChatProvider } from './chatProvider';

/**
 * Helper function to send requests to the Gemini API.
 */
async function callGemini(
	prompt: string,
	systemPrompt: string,
	context: vscode.ExtensionContext
): Promise<string> {
	const key = await context.secrets.get('gemini_api_key') || process.env.GEMINI_API_KEY || '';
	if (!key.trim()) {
		throw new Error('Gemini API Key is missing. Please set it using the command "Sinovex AI: Set Gemini API Key" or inside the sidebar.');
	}

	const config = vscode.workspace.getConfiguration('sinovex-ai');
	const modelName = config.get<string>('geminiModel', 'gemini-1.5-flash');

	try {
		const genAI = new GoogleGenerativeAI(key);
		const model = genAI.getGenerativeModel({
			model: modelName,
			systemInstruction: systemPrompt
		});

		const response = await model.generateContent(prompt);
		const text = response.response.text();
		if (text) {
			return text;
		} else {
			throw new Error('Empty response received from Gemini API.');
		}
	} catch (error: any) {
		throw new Error(`Gemini API Error: ${error.message || String(error)}`);
	}
}

/**
 * Asynchronously checks and retrieves the git diff.
 */
function getGitDiff(): Promise<string> {
	return new Promise((resolve, reject) => {
		const workspaceFolders = vscode.workspace.workspaceFolders;
		if (!workspaceFolders || workspaceFolders.length === 0) {
			return reject(new Error('No workspace folder is open. Please open a project workspace first.'));
		}

		const cwd = workspaceFolders[0].uri.fsPath;

		// 1. Run git diff --cached to get staged changes
		exec('git diff --cached', { cwd }, (err, stdout, stderr) => {
			if (err) {
				return reject(new Error(`Git command failed: ${stderr || err.message}. Is git initialized in this repository?`));
			}

			if (stdout.trim().length > 0) {
				return resolve(stdout);
			}

			// 2. Fall back to git diff for unstaged changes
			exec('git diff', { cwd }, (err2, stdout2, stderr2) => {
				if (err2) {
					return reject(new Error(`Git command failed: ${stderr2 || err2.message}`));
				}
				resolve(stdout2);
			});
		});
	});
}

/**
 * Activates the extension. Registers the sidebar webview and core commands.
 */
export function activate(context: vscode.ExtensionContext) {
	console.log('Sinovex AI Coding Agent extension is now active!');

	// Register the Webview View Provider for the chat sidebar
	const chatProvider = new SinovexChatProvider(context);
	context.subscriptions.push(
		vscode.window.registerWebviewViewProvider(SinovexChatProvider.viewType, chatProvider)
	);

	// Command: Set API Key
	const setApiKeyCommand = vscode.commands.registerCommand('sinovex-ai.setApiKey', async () => {
		const key = await vscode.window.showInputBox({
			prompt: 'Enter your Gemini API Key',
			placeHolder: 'AIzaSy...',
			password: true,
			ignoreFocusOut: true
		});
		if (key !== undefined) {
			await context.secrets.store('gemini_api_key', key.trim());
			vscode.window.showInformationMessage('Gemini API Key has been saved successfully.');
		}
	});

	// Command: Explain Selected Code
	const explainCommand = vscode.commands.registerCommand('sinovex-ai.explainSelectedCode', async () => {
		const editor = vscode.window.activeTextEditor;
		if (!editor) {
			vscode.window.showWarningMessage('No active editor found. Please open a file first.');
			return;
		}

		const selection = editor.selection;
		const selectedText = editor.document.getText(selection);

		if (!selectedText || selectedText.trim() === '') {
			vscode.window.showWarningMessage('No code selected! Please highlight the code you want to explain.');
			return;
		}

		await vscode.window.withProgress({
			location: vscode.ProgressLocation.Notification,
			title: "Sinovex AI",
			cancellable: false
		}, async (progress) => {
			progress.report({ message: "Explaining selected code using Gemini..." });
			try {
				const explanation = await callGemini(
					`Explain this code:\n\n${selectedText}`,
					"You are Sinovex AI, a helpful coding assistant. Explain code clearly and simply.",
					context
				);

				const document = await vscode.workspace.openTextDocument({
					content: explanation,
					language: 'markdown'
				});
				await vscode.window.showTextDocument(document);
			} catch (err: any) {
				vscode.window.showErrorMessage(err.message || String(err));
			}
		});
	});

	// Command: Improve Selected Code
	const improveCommand = vscode.commands.registerCommand('sinovex-ai.improveSelectedCode', async () => {
		const editor = vscode.window.activeTextEditor;
		if (!editor) {
			vscode.window.showWarningMessage('No active editor found. Please open a file first.');
			return;
		}

		const selection = editor.selection;
		const selectedText = editor.document.getText(selection);

		if (!selectedText || selectedText.trim() === '') {
			vscode.window.showWarningMessage('No code selected! Please highlight the code you want to improve.');
			return;
		}

		await vscode.window.withProgress({
			location: vscode.ProgressLocation.Notification,
			title: "Sinovex AI",
			cancellable: false
		}, async (progress) => {
			progress.report({ message: "Improving selected code using Gemini..." });
			try {
				const response = await callGemini(
					`Improve this code and explain the changes:\n\n${selectedText}`,
					"You are Sinovex AI, a helpful coding assistant. Improve the given code, provide the improved version, and clearly explain your improvements.",
					context
				);

				const document = await vscode.workspace.openTextDocument({
					content: response,
					language: 'markdown'
				});
				await vscode.window.showTextDocument(document);
			} catch (err: any) {
				vscode.window.showErrorMessage(err.message || String(err));
			}
		});
	});

	// Command: Generate Commit Message
	const commitMessageCommand = vscode.commands.registerCommand('sinovex-ai.generateCommitMessage', async () => {
		await vscode.window.withProgress({
			location: vscode.ProgressLocation.Notification,
			title: "Sinovex AI",
			cancellable: false
		}, async (progress) => {
			progress.report({ message: "Inspecting git diff and generating commit message using Gemini..." });
			try {
				const diff = await getGitDiff();

				if (!diff || diff.trim().length === 0) {
					vscode.window.showInformationMessage('No active git changes (staged or unstaged) detected in your workspace.');
					return;
				}

				const commitMessage = await callGemini(
					`Generate a git commit message for the following diff:\n\n${diff}`,
					"You are Sinovex AI, a helpful coding assistant. Generate a concise, conventional, and clear git commit message based on the provided git diff. Do not include markdown code block formatting or extra explanation, just return the commit message itself.",
					context
				);

				const document = await vscode.workspace.openTextDocument({
					content: commitMessage,
					language: 'plaintext'
				});
				await vscode.window.showTextDocument(document);
			} catch (err: any) {
				vscode.window.showErrorMessage(err.message || String(err));
			}
		});
	});

	// Register subscriptions
	context.subscriptions.push(setApiKeyCommand);
	context.subscriptions.push(explainCommand);
	context.subscriptions.push(improveCommand);
	context.subscriptions.push(commitMessageCommand);
}

export function deactivate() {}
