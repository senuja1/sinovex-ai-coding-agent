import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { exec } from 'child_process';
import { GoogleGenerativeAI, Tool, Content } from '@google/generative-ai';

// Interface representing a line of code in a diff
export interface DiffLine {
	type: 'added' | 'removed' | 'normal';
	text: string;
}

/**
 * Computes a line-by-line diff between old and new text content
 * using the Longest Common Subsequence (LCS) algorithm.
 */
export function computeLineDiff(oldContent: string, newContent: string): DiffLine[] {
	const oldLines = oldContent.split(/\r?\n/);
	const newLines = newContent.split(/\r?\n/);

	const dp: number[][] = Array(oldLines.length + 1)
		.fill(0)
		.map(() => Array(newLines.length + 1).fill(0));

	for (let i = 1; i <= oldLines.length; i++) {
		for (let j = 1; j <= newLines.length; j++) {
			if (oldLines[i - 1] === newLines[j - 1]) {
				dp[i][j] = dp[i - 1][j - 1] + 1;
			} else {
				dp[i][j] = Math.max(dp[i - 1][j], dp[i][j - 1]);
			}
		}
	}

	const diff: DiffLine[] = [];
	let i = oldLines.length;
	let j = newLines.length;

	while (i > 0 || j > 0) {
		if (i > 0 && j > 0 && oldLines[i - 1] === newLines[j - 1]) {
			diff.unshift({ type: 'normal', text: oldLines[i - 1] });
			i--;
			j--;
		} else if (j > 0 && (i === 0 || dp[i][j - 1] >= dp[i - 1][j])) {
			diff.unshift({ type: 'added', text: newLines[j - 1] });
			j--;
		} else if (i > 0 && (j === 0 || dp[i - 1][j] >= dp[i][j - 1])) {
			diff.unshift({ type: 'removed', text: oldLines[i - 1] });
			i--;
		}
	}

	return diff;
}

// Tool definitions for the upgraded agent
const agentTools: Tool[] = [
	{
		functionDeclarations: [
			{
				name: 'list_dir',
				description: 'List the contents of a directory in the workspace. Returns names and types (file/directory).',
				parameters: {
					type: 'OBJECT' as any,
					properties: {
						dirPath: {
							type: 'STRING' as any,
							description: 'The path of the directory to list (relative to workspace root). Use "." or empty string for root.'
						}
					},
					required: []
				}
			},
			{
				name: 'read_file',
				description: 'Read the contents of a file in the workspace.',
				parameters: {
					type: 'OBJECT' as any,
					properties: {
						filePath: {
							type: 'STRING' as any,
							description: 'The path of the file to read (relative to workspace root).'
						}
					},
					required: ['filePath']
				}
			},
			{
				name: 'write_file',
				description: 'Write (or overwrite) content to a file in the workspace.',
				parameters: {
					type: 'OBJECT' as any,
					properties: {
						filePath: {
							type: 'STRING' as any,
							description: 'The path of the file to write (relative to workspace root).'
						},
						content: {
							type: 'STRING' as any,
							description: 'The exact content to write into the file.'
						}
					},
					required: ['filePath', 'content']
				}
			},
			{
				name: 'edit_file_patch',
				description: 'Make precise search-and-replace modifications to an existing file in the workspace.',
				parameters: {
					type: 'OBJECT' as any,
					properties: {
						filePath: {
							type: 'STRING' as any,
							description: 'The path of the file to modify (relative to workspace root).'
						},
						searchBlock: {
							type: 'STRING' as any,
							description: 'The exact block of code to search for. Make sure to match whitespace and indentation exactly.'
						},
						replaceBlock: {
							type: 'STRING' as any,
							description: 'The block of code to replace the searchBlock with.'
						}
					},
					required: ['filePath', 'searchBlock', 'replaceBlock']
				}
			},
			{
				name: 'search_grep',
				description: 'Search for a query string or regular expression across all files in the workspace (ignoring node_modules, dist, etc.).',
				parameters: {
					type: 'OBJECT' as any,
					properties: {
						query: {
							type: 'STRING' as any,
							description: 'The query string to search for (case-insensitive).'
						}
					},
					required: ['query']
				}
			},
			{
				name: 'run_command',
				description: 'Run a terminal command in the workspace folder. Use this to run builds, tests, or compile.',
				parameters: {
					type: 'OBJECT' as any,
					properties: {
						command: {
							type: 'STRING' as any,
							description: 'The command to execute in the terminal.'
						}
					},
					required: ['command']
				}
			}
		]
	}
];

export class SinovexAgent {
	private apiKey: string;
	private modelName: string;
	private genAI: GoogleGenerativeAI;
	private history: Content[] = [];

	constructor(apiKey: string, modelName: string = 'gemini-1.5-flash') {
		this.apiKey = apiKey;
		this.modelName = modelName;
		this.genAI = new GoogleGenerativeAI(apiKey);
	}

	private resolvePath(relPath: string): string {
		const workspaceFolders = vscode.workspace.workspaceFolders;
		if (!workspaceFolders || workspaceFolders.length === 0) {
			throw new Error("No active workspace folder open.");
		}
		const workspaceRoot = workspaceFolders[0].uri.fsPath;
		const resolved = path.resolve(workspaceRoot, relPath);

		if (!resolved.startsWith(workspaceRoot)) {
			throw new Error(`Access denied: Path "${relPath}" resolves outside the workspace root.`);
		}
		return resolved;
	}

	public async sendMessage(
		userMessage: string,
		onTextChunk: (text: string) => void,
		onToolCallStarted: (name: string, args: any) => void,
		onRequestApproval: (name: string, args: any) => Promise<boolean>,
		onToolCallResult: (name: string, result: any) => void
	): Promise<void> {
		const config = vscode.workspace.getConfiguration('sinovex-ai');
		const autoApproveReadOnly = config.get<boolean>('autoApproveReadOnly', true);

		this.history.push({
			role: 'user',
			parts: [{ text: userMessage }]
		});

		const systemInstruction = `You are Sinovex AI, an advanced, Claude-level agentic software engineering assistant.
You can read/write/edit files, run searches, list directories, and execute shell commands in the workspace.

When making modifications to files:
1. Always prefer using edit_file_patch instead of write_file for modifying existing files. It is faster, uses fewer tokens, and generates clean visual diffs.
2. Ensure the searchBlock matches the existing file contents exactly (including indentation and spaces).
3. If searchBlock is not found, read the file first to check the exact lines.
4. Keep the user updated on your progress and explain what you are doing before calling tools.
5. All file paths must be relative to the workspace root.
`;

		let continueLoop = true;

		while (continueLoop) {
			const model = this.genAI.getGenerativeModel({
				model: this.modelName,
				systemInstruction: systemInstruction,
			});

			const resultStream = await model.generateContentStream({
				contents: this.history,
				tools: agentTools
			});

			let responseText = '';
			const functionCallsToRun: any[] = [];

			for await (const chunk of resultStream.stream) {
				const text = chunk.text();
				if (text) {
					responseText += text;
					onTextChunk(text);
				}

				const calls = chunk.functionCalls();
				if (calls && calls.length > 0) {
					functionCallsToRun.push(...calls);
				}
			}

			if (functionCallsToRun.length === 0) {
				if (responseText) {
					this.history.push({
						role: 'model',
						parts: [{ text: responseText }]
					});
				}
				continueLoop = false;
				break;
			}

			const modelParts: any[] = [];
			if (responseText) {
				modelParts.push({ text: responseText });
			}
			functionCallsToRun.forEach(fc => {
				modelParts.push({ functionCall: fc });
			});

			this.history.push({
				role: 'model',
				parts: modelParts
			});

			const toolResponses: any[] = [];

			for (const call of functionCallsToRun) {
				onToolCallStarted(call.name, call.args);

				const isReadOnly = ['list_dir', 'read_file', 'search_grep'].includes(call.name);
				const needsApproval = !isReadOnly || !autoApproveReadOnly;

				let approved = true;
				let approvalArgs = { ...call.args };

				// If it's a file edit or write, compute the diff and attach it to the approval arguments
				if (needsApproval && (call.name === 'edit_file_patch' || call.name === 'write_file')) {
					try {
						const filePath = call.args.filePath;
						const resolved = this.resolvePath(filePath);
						const fileExists = fs.existsSync(resolved);
						const originalContent = fileExists ? await fs.promises.readFile(resolved, 'utf-8') : '';
						
						let modifiedContent = '';
						if (call.name === 'edit_file_patch') {
							const search = call.args.searchBlock;
							const replace = call.args.replaceBlock;
							const idx = originalContent.indexOf(search);
							if (idx === -1) {
								throw new Error(`Search block not found in file. Indentation and whitespace must match exactly.`);
							}
							modifiedContent = originalContent.substring(0, idx) + replace + originalContent.substring(idx + search.length);
						} else {
							// write_file
							modifiedContent = call.args.content;
						}

						// Calculate visual diff
						const diff = computeLineDiff(originalContent, modifiedContent);
						approvalArgs.diff = diff;
						approvalArgs.isNewFile = !fileExists;
					} catch (diffErr: any) {
						// Fallback if diff calculation fails
						approvalArgs.diffError = diffErr.message || String(diffErr);
					}
				}

				if (needsApproval) {
					approved = await onRequestApproval(call.name, approvalArgs);
				}

				let toolResult: any;

				if (!approved) {
					toolResult = { error: "User rejected execution of this tool call." };
				} else {
					try {
						toolResult = await this.executeTool(call.name, call.args);
					} catch (err: any) {
						toolResult = { error: err.message || String(err) };
					}
				}

				onToolCallResult(call.name, toolResult);

				toolResponses.push({
					functionResponse: {
						name: call.name,
						response: toolResult
					}
				});
			}

			this.history.push({
				role: 'user',
				parts: toolResponses
			});

			onTextChunk('\n\n*(Processing tool results...)*\n\n');
		}
	}

	private async executeTool(name: string, args: any): Promise<any> {
		switch (name) {
			case 'list_dir': {
				const dirPath = args.dirPath || '.';
				const resolved = this.resolvePath(dirPath);
				const entries = await fs.promises.readdir(resolved, { withFileTypes: true });
				return {
					directory: dirPath,
					files: entries.map(e => ({
						name: e.name,
						type: e.isDirectory() ? 'directory' : 'file'
					}))
				};
			}

			case 'read_file': {
				const filePath = args.filePath;
				const resolved = this.resolvePath(filePath);
				const content = await fs.promises.readFile(resolved, 'utf-8');
				return { filePath, content };
			}

			case 'write_file': {
				const filePath = args.filePath;
				const content = args.content;
				const resolved = this.resolvePath(filePath);

				const parentDir = path.dirname(resolved);
				await fs.promises.mkdir(parentDir, { recursive: true });

				await fs.promises.writeFile(resolved, content, 'utf-8');
				return {
					filePath,
					success: true,
					bytesWritten: Buffer.byteLength(content)
				};
			}

			case 'edit_file_patch': {
				const filePath = args.filePath;
				const search = args.searchBlock;
				const replace = args.replaceBlock;
				const resolved = this.resolvePath(filePath);

				const original = await fs.promises.readFile(resolved, 'utf-8');
				const index = original.indexOf(search);
				if (index === -1) {
					throw new Error(`Search block was not found in "${filePath}". It must match characters and spacing exactly.`);
				}

				const modified = original.substring(0, index) + replace + original.substring(index + search.length);
				await fs.promises.writeFile(resolved, modified, 'utf-8');
				return {
					filePath,
					success: true,
					bytesWritten: Buffer.byteLength(replace) - Buffer.byteLength(search)
				};
			}

			case 'search_grep': {
				const query = args.query;
				const workspaceFolders = vscode.workspace.workspaceFolders;
				if (!workspaceFolders || workspaceFolders.length === 0) {
					throw new Error("No active workspace folder");
				}
				const root = workspaceFolders[0].uri.fsPath;
				const results: any[] = [];

				const scan = async (dir: string) => {
					const entries = await fs.promises.readdir(dir, { withFileTypes: true });
					for (const entry of entries) {
						const fullPath = path.join(dir, entry.name);
						const relPath = path.relative(root, fullPath);

						if (entry.isDirectory()) {
							if (['node_modules', 'dist', 'out', '.git', '.vscode'].includes(entry.name)) {
								continue;
							}
							await scan(fullPath);
						} else {
							const ext = path.extname(entry.name).toLowerCase();
							if (['.ts', '.js', '.json', '.html', '.css', '.md', '.txt', '.py', '.cpp', '.h', '.cs', '.sh', '.yml', '.yaml'].includes(ext)) {
								const content = await fs.promises.readFile(fullPath, 'utf-8');
								const lines = content.split(/\r?\n/);
								lines.forEach((line, index) => {
									if (line.toLowerCase().includes(query.toLowerCase())) {
										results.push({
											filePath: relPath,
											lineNumber: index + 1,
											lineContent: line.trim()
										});
									}
								});
							}
						}
					}
				};

				await scan(root);
				return {
					query,
					matches: results.slice(0, 100),
					totalMatches: results.length
				};
			}

			case 'run_command': {
				const command = args.command;
				const workspaceFolders = vscode.workspace.workspaceFolders;
				if (!workspaceFolders || workspaceFolders.length === 0) {
					throw new Error("No active workspace folder");
				}
				const cwd = workspaceFolders[0].uri.fsPath;

				return new Promise((resolve) => {
					exec(command, { cwd }, (error, stdout, stderr) => {
						resolve({
							command,
							exitCode: error ? error.code : 0,
							stdout,
							stderr
						});
					});
				});
			}

			default:
				throw new Error(`Tool "${name}" is not implemented.`);
		}
	}

	public clearHistory() {
		this.history = [];
	}

	public getHistory(): Content[] {
		return this.history;
	}
}
