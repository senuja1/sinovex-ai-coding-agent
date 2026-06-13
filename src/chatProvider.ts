import * as vscode from 'vscode';
import { SinovexAgent } from './agent';

export class SinovexChatProvider implements vscode.WebviewViewProvider {
	public static readonly viewType = 'sinovex-ai.chat-view';
	private _view?: vscode.WebviewView;
	private _agent?: SinovexAgent;
	private _pendingApprovals = new Map<string, (approved: boolean) => void>();

	constructor(private readonly context: vscode.ExtensionContext) {}

	public async resolveWebviewView(
		webviewView: vscode.WebviewView,
		context: vscode.WebviewViewResolveContext,
		_token: vscode.CancellationToken
	) {
		this._view = webviewView;

		webviewView.webview.options = {
			enableScripts: true,
			localResourceRoots: [this.context.extensionUri]
		};

		webviewView.webview.html = this.getHtmlForWebview(webviewView.webview);

		webviewView.webview.onDidReceiveMessage(async (data) => {
			switch (data.type) {
				case 'sendMessage':
					await this.handleUserMessage(data.text);
					break;
				case 'respondApproval':
					const resolver = this._pendingApprovals.get(data.toolCallId);
					if (resolver) {
						resolver(data.approved);
						this._pendingApprovals.delete(data.toolCallId);
					}
					break;
				case 'setApiKey':
					await this.context.secrets.store('gemini_api_key', data.key);
					this._agent = undefined; 
					webviewView.webview.postMessage({ type: 'apiKeyStatus', hasKey: true });
					vscode.window.showInformationMessage('Gemini API Key has been saved successfully.');
					break;
				case 'clearChat':
					if (this._agent) {
						this._agent.clearHistory();
					}
					webviewView.webview.postMessage({ type: 'chatCleared' });
					break;
				case 'checkApiKey':
					const hasKey = await this.hasApiKey();
					webviewView.webview.postMessage({ type: 'apiKeyStatus', hasKey });
					break;
			}
		});

		const hasKey = await this.hasApiKey();
		webviewView.webview.postMessage({ type: 'apiKeyStatus', hasKey });
	}

	private async hasApiKey(): Promise<boolean> {
		const key = await this.context.secrets.get('gemini_api_key') || process.env.GEMINI_API_KEY || '';
		return !!key.trim();
	}

	private async handleUserMessage(text: string) {
		const key = await this.context.secrets.get('gemini_api_key') || process.env.GEMINI_API_KEY || '';
		if (!key.trim()) {
			this._view?.webview.postMessage({
				type: 'error',
				text: 'Gemini API Key is missing. Please enter your API key at the top of the sidebar panel.'
			});
			return;
		}

		const config = vscode.workspace.getConfiguration('sinovex-ai');
		const modelName = config.get<string>('geminiModel', 'gemini-1.5-flash');

		if (!this._agent) {
			this._agent = new SinovexAgent(key, modelName);
		}

		this._view?.webview.postMessage({ type: 'agentThinking' });

		try {
			await this._agent.sendMessage(
				text,
				(chunk) => {
					this._view?.webview.postMessage({ type: 'streamChunk', text: chunk });
				},
				(name, args) => {
					this._view?.webview.postMessage({ type: 'toolCallStarted', name, args });
				},
				async (name, args) => {
					const id = Math.random().toString(36).substring(7);
					this._view?.webview.postMessage({
						type: 'requestApproval',
						toolCallId: id,
						name,
						args
					});
					return new Promise<boolean>((resolve) => {
						this._pendingApprovals.set(id, resolve);
					});
				},
				(name, result) => {
					this._view?.webview.postMessage({ type: 'toolCallResult', name, result });
				}
			);

			this._view?.webview.postMessage({ type: 'agentFinished' });
		} catch (err: any) {
			this._view?.webview.postMessage({ type: 'error', text: err.message || String(err) });
			this._view?.webview.postMessage({ type: 'agentFinished' });
		}
	}

	private getHtmlForWebview(webview: vscode.Webview): string {
		return `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8">
	<meta name="viewport" content="width=device-width, initial-scale=1.0">
	<title>Sinovex Coding Agent</title>
	<link rel="preconnect" href="https://fonts.googleapis.com">
	<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
	<link href="https://fonts.googleapis.com/css2?family=Outfit:wght@300;400;600;700&family=JetBrains+Mono:wght@400;500;700&display=swap" rel="stylesheet">
	<style>
		:root {
			--font-sans: 'Outfit', -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
			--font-mono: 'JetBrains Mono', monospace;
			--gradient-primary: linear-gradient(135deg, #8e2de2 0%, #4a00e0 100%);
			--bg-glass: rgba(30, 30, 45, 0.45);
			--border-glass: rgba(255, 255, 255, 0.08);
			--text-light: #f5f5fa;
			--text-muted: #9e9eb0;
			--glow-color: rgba(142, 45, 226, 0.4);
		}

		body {
			background-color: var(--vscode-sideBar-background);
			color: var(--vscode-sideBar-foreground, #cccccc);
			font-family: var(--font-sans);
			margin: 0;
			padding: 0;
			display: flex;
			flex-direction: column;
			height: 100vh;
			box-sizing: border-box;
			overflow: hidden;
		}

		.header {
			padding: 12px 16px;
			background: var(--bg-glass);
			backdrop-filter: blur(10px);
			border-bottom: 1px solid var(--border-glass);
			display: flex;
			flex-direction: column;
			gap: 8px;
			z-index: 10;
		}

		.header-title {
			font-weight: 700;
			font-size: 1.1rem;
			background: linear-gradient(90deg, #b06ab3, #4568dc);
			-webkit-background-clip: text;
			-webkit-text-fill-color: transparent;
			display: flex;
			align-items: center;
			justify-content: space-between;
		}

		.api-key-container {
			display: flex;
			gap: 6px;
		}

		.api-key-input {
			flex: 1;
			background: rgba(0, 0, 0, 0.2);
			border: 1px solid var(--border-glass);
			border-radius: 6px;
			color: white;
			padding: 6px 10px;
			font-size: 0.85rem;
			outline: none;
			transition: border-color 0.25s;
		}

		.api-key-input:focus {
			border-color: #8e2de2;
			box-shadow: 0 0 6px var(--glow-color);
		}

		.btn {
			background: var(--gradient-primary);
			border: none;
			border-radius: 6px;
			color: white;
			cursor: pointer;
			font-family: var(--font-sans);
			font-weight: 600;
			padding: 6px 12px;
			font-size: 0.85rem;
			transition: all 0.2s;
			box-shadow: 0 2px 5px rgba(0,0,0,0.2);
		}

		.btn:hover {
			opacity: 0.9;
			transform: translateY(-1px);
			box-shadow: 0 4px 10px var(--glow-color);
		}

		.btn-secondary {
			background: rgba(255, 255, 255, 0.07);
			color: var(--text-light);
			border: 1px solid var(--border-glass);
		}

		.btn-secondary:hover {
			background: rgba(255, 255, 255, 0.12);
		}

		.btn-xs {
			padding: 3px 8px;
			font-size: 0.75rem;
			border-radius: 4px;
		}

		.chat-area {
			flex: 1;
			overflow-y: auto;
			padding: 16px;
			display: flex;
			flex-direction: column;
			gap: 16px;
			scroll-behavior: smooth;
		}

		.message {
			display: flex;
			flex-direction: column;
			max-width: 90%;
			animation: fadeIn 0.3s ease-out;
		}

		.message.user {
			align-self: flex-end;
			background: var(--gradient-primary);
			color: white;
			border-radius: 14px 14px 2px 14px;
			padding: 10px 14px;
			box-shadow: 0 4px 8px rgba(74, 0, 224, 0.15);
		}

		.message.agent {
			align-self: flex-start;
			background: rgba(255, 255, 255, 0.04);
			border: 1px solid var(--border-glass);
			border-radius: 14px 14px 14px 2px;
			padding: 12px 14px;
			color: var(--text-light);
		}

		.message-label {
			font-size: 0.75rem;
			font-weight: 700;
			text-transform: uppercase;
			letter-spacing: 0.5px;
			margin-bottom: 4px;
			color: var(--text-muted);
		}

		.message.user .message-label {
			color: rgba(255, 255, 255, 0.7);
			text-align: right;
		}

		.message-content {
			font-size: 0.92rem;
			line-height: 1.5;
			word-break: break-word;
		}

		.message-content h1, .message-content h2, .message-content h3 {
			margin: 10px 0 6px 0;
			color: #b06ab3;
			font-weight: 600;
		}
		.message-content h1 { font-size: 1.2rem; }
		.message-content h2 { font-size: 1.1rem; }
		.message-content h3 { font-size: 1rem; }
		
		.message-content ul, .message-content ol {
			margin: 6px 0;
			padding-left: 20px;
		}

		.message-content p {
			margin: 6px 0;
		}

		.code-block-container {
			background: #0d0d12;
			border: 1px solid var(--border-glass);
			border-radius: 6px;
			margin: 8px 0;
			overflow: hidden;
		}

		.code-block-header {
			background: rgba(255,255,255,0.02);
			border-bottom: 1px solid var(--border-glass);
			padding: 4px 10px;
			font-size: 0.75rem;
			color: var(--text-muted);
			font-family: var(--font-mono);
		}

		.code-block-container pre {
			margin: 0;
			padding: 10px;
			overflow-x: auto;
		}

		.code-block-container code {
			font-family: var(--font-mono);
			font-size: 0.85rem;
		}

		.inline-code {
			background: rgba(255, 255, 255, 0.08);
			padding: 2px 4px;
			border-radius: 4px;
			font-family: var(--font-mono);
			font-size: 0.85rem;
		}

		/* Upgrade: Visual Diff elements */
		.diff-viewer {
			background: #09090d;
			border: 1px solid var(--border-glass);
			border-radius: 6px;
			overflow: hidden;
			margin: 8px 0;
			font-family: var(--font-mono);
			font-size: 0.82rem;
			max-height: 250px;
			overflow-y: auto;
		}

		.diff-header {
			background: rgba(255,255,255,0.02);
			border-bottom: 1px solid var(--border-glass);
			padding: 5px 10px;
			font-size: 0.75rem;
			color: var(--text-light);
			font-weight: 600;
		}

		.diff-content {
			display: flex;
			flex-direction: column;
		}

		.diff-line {
			display: flex;
			white-space: pre-wrap;
			padding: 2px 8px;
		}

		.diff-line-added {
			background: rgba(76, 175, 80, 0.12);
			color: #81c784;
		}

		.diff-line-removed {
			background: rgba(244, 67, 54, 0.12);
			color: #e57373;
		}

		.diff-line-normal {
			color: #a0a0b0;
		}

		.diff-prefix {
			width: 14px;
			user-select: none;
			font-weight: bold;
		}

		.diff-text {
			flex: 1;
		}

		/* Upgrade: Collapsible Terminal Logs */
		.terminal-wrapper {
			margin: 6px 0;
			display: flex;
			flex-direction: column;
			gap: 4px;
		}

		.terminal-container {
			background: #09090c;
			border: 1px solid rgba(255, 255, 255, 0.05);
			border-radius: 6px;
			padding: 8px 10px;
			font-family: var(--font-mono);
			font-size: 0.8rem;
			color: #39ff14;
			max-height: 150px;
			overflow-y: auto;
			white-space: pre-wrap;
			animation: slideDown 0.2s ease-out;
		}

		/* Upgrade: Search Results View */
		.search-results {
			background: rgba(255, 255, 255, 0.02);
			border: 1px solid var(--border-glass);
			border-radius: 6px;
			padding: 10px;
			display: flex;
			flex-direction: column;
			gap: 6px;
		}

		.search-list {
			display: flex;
			flex-direction: column;
			gap: 6px;
			max-height: 180px;
			overflow-y: auto;
		}

		.search-item {
			background: rgba(0, 0, 0, 0.2);
			border: 1px solid rgba(255, 255, 255, 0.03);
			border-radius: 4px;
			padding: 6px 8px;
			display: flex;
			flex-direction: column;
			gap: 2px;
		}

		.search-file {
			font-size: 0.75rem;
			color: #b06ab3;
			font-weight: 600;
		}

		.search-code {
			font-family: var(--font-mono);
			font-size: 0.8rem;
			color: var(--text-light);
			background: rgba(255,255,255,0.02);
			padding: 2px 4px;
			border-radius: 2px;
			white-space: nowrap;
			overflow: hidden;
			text-overflow: ellipsis;
		}

		/* Tool cards */
		.tool-card {
			background: rgba(255, 179, 0, 0.04);
			border: 1px solid rgba(255, 179, 0, 0.2);
			border-radius: 10px;
			padding: 12px;
			margin: 10px 0;
			display: flex;
			flex-direction: column;
			gap: 8px;
			animation: slideIn 0.25s ease-out;
		}

		.tool-card.approved {
			background: rgba(76, 175, 80, 0.04);
			border-color: rgba(76, 175, 80, 0.2);
		}

		.tool-card.rejected {
			background: rgba(244, 67, 54, 0.04);
			border-color: rgba(244, 67, 54, 0.2);
		}

		.tool-header {
			display: flex;
			align-items: center;
			gap: 8px;
			font-weight: 600;
			font-size: 0.85rem;
		}

		.tool-status-dot {
			width: 8px;
			height: 8px;
			border-radius: 50%;
			background-color: #ffb300;
		}

		.approved .tool-status-dot { background-color: #4caf50; }
		.rejected .tool-status-dot { background-color: #f44336; }

		.tool-body {
			font-size: 0.85rem;
			color: var(--text-muted);
		}

		.tool-actions {
			display: flex;
			gap: 8px;
			margin-top: 4px;
		}

		.btn-approve {
			background: #2e7d32;
			flex: 1;
		}
		.btn-approve:hover {
			box-shadow: 0 0 8px rgba(76, 175, 80, 0.4);
		}

		.btn-reject {
			background: #c62828;
			flex: 1;
		}
		.btn-reject:hover {
			box-shadow: 0 0 8px rgba(244, 67, 54, 0.4);
		}

		.typing-indicator {
			align-self: flex-start;
			background: rgba(255, 255, 255, 0.04);
			border: 1px solid var(--border-glass);
			border-radius: 12px;
			padding: 10px 14px;
			display: flex;
			gap: 4px;
			align-items: center;
			animation: fadeIn 0.3s;
		}

		.dot {
			width: 6px;
			height: 6px;
			background-color: var(--text-muted);
			border-radius: 50%;
			animation: bounce 1.4s infinite ease-in-out both;
		}

		.dot:nth-child(1) { animation-delay: -0.32s; }
		.dot:nth-child(2) { animation-delay: -0.16s; }

		.input-section {
			padding: 16px;
			background: var(--bg-glass);
			backdrop-filter: blur(10px);
			border-top: 1px solid var(--border-glass);
			display: flex;
			flex-direction: column;
			gap: 8px;
		}

		.input-container {
			display: flex;
			gap: 8px;
		}

		.chat-input {
			flex: 1;
			background: rgba(0, 0, 0, 0.25);
			border: 1px solid var(--border-glass);
			border-radius: 8px;
			color: white;
			padding: 10px 12px;
			font-family: var(--font-sans);
			font-size: 0.9rem;
			outline: none;
			resize: none;
			height: 40px;
			max-height: 100px;
			box-sizing: border-box;
			transition: border-color 0.2s;
		}

		.chat-input:focus {
			border-color: #8e2de2;
			box-shadow: 0 0 6px var(--glow-color);
		}

		.input-footer {
			display: flex;
			justify-content: space-between;
			align-items: center;
		}

		.footer-info {
			font-size: 0.75rem;
			color: var(--text-muted);
		}

		@keyframes fadeIn {
			from { opacity: 0; transform: translateY(4px); }
			to { opacity: 1; transform: translateY(0); }
		}

		@keyframes slideIn {
			from { transform: translateX(-10px); opacity: 0; }
			to { transform: translateX(0); opacity: 1; }
		}

		@keyframes slideDown {
			from { opacity: 0; transform: translateY(-5px); }
			to { opacity: 1; transform: translateY(0); }
		}

		@keyframes bounce {
			0%, 80%, 100% { transform: scale(0); }
			40% { transform: scale(1.0); }
		}
	</style>
</head>
<body>
	<div class="header">
		<div class="header-title">
			<span>Sinovex AI Agent v2</span>
			<button class="btn btn-secondary" style="padding: 2px 8px; font-size: 0.75rem;" id="clear-btn">Clear Chat</button>
		</div>
		<div class="api-key-container" id="key-setup" style="display: none;">
			<input type="password" class="api-key-input" id="key-input" placeholder="Enter Gemini API Key...">
			<button class="btn" id="save-key-btn">Save</button>
		</div>
		<div id="key-active-badge" style="font-size: 0.75rem; color: #4caf50; display: flex; align-items: center; gap: 4px;">
			<span style="display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: #4caf50;"></span>
			Gemini API Key Active (Click Clear to Reset)
		</div>
	</div>

	<div class="chat-area" id="chat-area">
		<div class="message agent">
			<div class="message-label">Sinovex Agent</div>
			<div class="message-content">
				Hello! I have been upgraded to **Claude-level agentic capabilities**. 
				I can now perform precise patch edits, scan your workspace for code patterns using grep, and display visual, color-coded diff previews. Try asking me to modify something!
			</div>
		</div>
	</div>

	<div class="typing-indicator" id="thinking-indicator" style="display: none; margin: 0 16px 16px 16px;">
		<span class="dot"></span>
		<span class="dot"></span>
		<span class="dot"></span>
	</div>

	<div class="input-section">
		<div class="input-container">
			<textarea class="chat-input" id="chat-input" placeholder="Ask a question or describe a task..."></textarea>
		</div>
		<div class="input-footer">
			<span class="footer-info">Press Enter to send</span>
			<button class="btn" id="send-btn">Send</button>
		</div>
	</div>

	<script>
		const vscode = acquireVsCodeApi();

		const chatArea = document.getElementById('chat-area');
		const chatInput = document.getElementById('chat-input');
		const sendBtn = document.getElementById('send-btn');
		const clearBtn = document.getElementById('clear-btn');
		const keySetup = document.getElementById('key-setup');
		const keyInput = document.getElementById('key-input');
		const saveKeyBtn = document.getElementById('save-key-btn');
		const keyBadge = document.getElementById('key-active-badge');
		const thinkingIndicator = document.getElementById('thinking-indicator');

		let currentAgentMsg = null;
		let currentAgentContentElement = null;
		let currentAgentText = '';

		chatInput.addEventListener('input', () => {
			chatInput.style.height = 'auto';
			chatInput.style.height = Math.min(chatInput.scrollHeight, 100) + 'px';
		});

		vscode.postMessage({ type: 'checkApiKey' });

		chatInput.addEventListener('keydown', (e) => {
			if (e.key === 'Enter' && !e.shiftKey) {
				e.preventDefault();
				sendMessage();
			}
		});

		sendBtn.addEventListener('click', sendMessage);

		clearBtn.addEventListener('click', () => {
			vscode.postMessage({ type: 'clearChat' });
		});

		saveKeyBtn.addEventListener('click', () => {
			const key = keyInput.value.trim();
			if (key) {
				vscode.postMessage({ type: 'setApiKey', key });
				keyInput.value = '';
			}
		});

		function sendMessage() {
			const text = chatInput.value.trim();
			if (!text) return;

			addMessage(text, 'user', 'You');

			vscode.postMessage({ type: 'sendMessage', text });
			chatInput.value = '';
			chatInput.style.height = '40px';
		}

		function addMessage(text, role, label) {
			const msgDiv = document.createElement('div');
			msgDiv.className = 'message ' + role;
			
			const labelDiv = document.createElement('div');
			labelDiv.className = 'message-label';
			labelDiv.textContent = label;
			msgDiv.appendChild(labelDiv);

			const contentDiv = document.createElement('div');
			contentDiv.className = 'message-content';
			contentDiv.innerHTML = role === 'agent' ? renderMarkdown(text) : escapeHtml(text);
			msgDiv.appendChild(contentDiv);

			chatArea.appendChild(msgDiv);
			scrollToBottom();

			if (role === 'agent') {
				currentAgentMsg = msgDiv;
				currentAgentContentElement = contentDiv;
				currentAgentText = text;
			}
		}

		function escapeHtml(text) {
			if (!text) return '';
			return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\\n/g, '<br>');
		}

		function renderMarkdown(md) {
			if (!md) return '';
			let html = md;
			html = html.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
			
			html = html.replace(/\`\`\`(\\w*)\\n([\\s\\S]*?)\`\`\`/g, (match, lang, code) => {
				return '<div class="code-block-container"><div class="code-block-header">' + (lang || 'code') + '</div><pre><code>' + code.trim() + '</code></pre></div>';
			});
			
			html = html.replace(/\`([^\`]+)\`/g, '<code class="inline-code">$1</code>');
			html = html.replace(/\\*\\*([^*]+)\\*\\?/g, '<strong>$1</strong>');
			html = html.replace(/^### (.*$)/gim, '<h3>$1</h3>');
			html = html.replace(/^## (.*$)/gim, '<h2>$1</h2>');
			html = html.replace(/^# (.*$)/gim, '<h1>$1</h1>');
			html = html.replace(/^\\s*[-*]\\s+(.*$)/gim, '<ul><li>$1</li></ul>');
			html = html.replace(/<\\/ul>\\s*<ul>/g, ''); 
			html = html.replace(/\\n/g, '<br>');

			return html;
		}

		function scrollToBottom() {
			chatArea.scrollTop = chatArea.scrollHeight;
		}

		window.toggleTerminal = function(btn) {
			const container = btn.nextElementSibling;
			if (container.style.display === 'none') {
				container.style.display = 'block';
				btn.textContent = 'Hide Output';
			} else {
				container.style.display = 'none';
				btn.textContent = 'Show Output';
			}
			scrollToBottom();
		};

		window.addEventListener('message', (event) => {
			const message = event.data;

			switch (message.type) {
				case 'apiKeyStatus':
					if (message.hasKey) {
						keySetup.style.display = 'none';
						keyBadge.style.display = 'flex';
					} else {
						keySetup.style.display = 'flex';
						keyBadge.style.display = 'none';
					}
					break;
				case 'agentThinking':
					thinkingIndicator.style.display = 'flex';
					currentAgentMsg = null;
					currentAgentContentElement = null;
					currentAgentText = '';
					scrollToBottom();
					break;
				case 'streamChunk':
					thinkingIndicator.style.display = 'none';
					if (!currentAgentMsg) {
						addMessage(message.text, 'agent', 'Sinovex Agent');
					} else {
						currentAgentText += message.text;
						currentAgentContentElement.innerHTML = renderMarkdown(currentAgentText);
						scrollToBottom();
					}
					break;
				case 'agentFinished':
					thinkingIndicator.style.display = 'none';
					currentAgentMsg = null;
					currentAgentContentElement = null;
					currentAgentText = '';
					break;
				case 'error':
					thinkingIndicator.style.display = 'none';
					addMessage(message.text, 'agent', 'System Error');
					break;
				case 'chatCleared':
					chatArea.innerHTML = '<div class="message agent"><div class="message-label">Sinovex Agent</div><div class="message-content">Chat history cleared. How can I help you?</div></div>';
					break;
				
				case 'toolCallStarted': {
					const card = document.createElement('div');
					card.className = 'tool-card';
					card.id = 'tool-' + message.name;
					card.innerHTML = \`
						<div class="tool-header">
							<span class="tool-status-dot"></span>
							<span>Running: \${message.name}</span>
						</div>
						<div class="tool-body">
							Initializing...
						</div>
					\`;
					chatArea.appendChild(card);
					scrollToBottom();
					break;
				}
				
				case 'requestApproval': {
					const card = document.createElement('div');
					card.className = 'tool-card';
					card.id = 'approval-' + message.toolCallId;
					
					let details = '';
					let diffRender = '';

					if (message.name === 'edit_file_patch' || message.name === 'write_file') {
						const isPatch = message.name === 'edit_file_patch';
						details = isPatch 
							? 'wants to patch file: <strong>' + escapeHtml(message.args.filePath) + '</strong>'
							: 'wants to write file: <strong>' + escapeHtml(message.args.filePath) + '</strong>';
						
						if (message.args.diff) {
							// Filter diff lines to collapse large unchanged segments
							let diffLinesHTML = '';
							let unchangedStreak = 0;
							let lineIndex = 0;

							message.args.diff.forEach((line) => {
								if (line.type === 'normal') {
									unchangedStreak++;
									// Render normal lines only if close to changes (3 lines context)
									if (unchangedStreak <= 3 || lineIndex > message.args.diff.length - 4) {
										diffLinesHTML += \`<div class="diff-line diff-line-normal"><span class="diff-prefix">&nbsp;</span><span class="diff-text">\${escapeHtml(line.text)}</span></div>\`;
									} else if (unchangedStreak === 4) {
										diffLinesHTML += \`<div class="diff-line" style="color: var(--text-muted); background: rgba(255,255,255,0.01); justify-content: center; font-size: 0.75rem; font-style: italic;">... unchanged lines ...</div>\`;
									}
								} else {
									unchangedStreak = 0;
									const isAdd = line.type === 'added';
									const lineClass = isAdd ? 'diff-line-added' : 'diff-line-removed';
									const prefix = isAdd ? '+' : '-';
									diffLinesHTML += \`<div class="diff-line \${lineClass}"><span class="diff-prefix">\${prefix}</span><span class="diff-text">\${escapeHtml(line.text)}</span></div>\`;
								}
								lineIndex++;
							});

							diffRender = \`
								<div class="diff-viewer">
									<div class="diff-header">\${escapeHtml(message.args.filePath)} (\${message.args.isNewFile ? 'New File' : 'Diff Preview'})</div>
									<div class="diff-content">\${diffLinesHTML}</div>
								</div>
							\`;
						} else if (message.args.diffError) {
							diffRender = '<div style="color: #f44336; font-size: 0.8rem; margin: 4px 0;">Error calculating preview: ' + escapeHtml(message.args.diffError) + '</div>';
						}
					} else if (message.name === 'run_command') {
						details = 'wants to run command: <code class="inline-code">' + escapeHtml(message.args.command) + '</code>';
					} else {
						details = 'wants to call tool: <strong>' + message.name + '</strong>';
					}

					card.innerHTML = \`
						<div class="tool-header">
							<span class="tool-status-dot"></span>
							<span>Approval Request: \${message.name}</span>
						</div>
						<div class="tool-body" style="margin-bottom: 8px;">
							The agent \${details}.
							\${diffRender}
						</div>
						<div class="tool-actions">
							<button class="btn btn-approve" onclick="approveTool('\${message.toolCallId}', true)">Approve</button>
							<button class="btn btn-reject" onclick="approveTool('\${message.toolCallId}', false)">Reject</button>
						</div>
					\`;
					chatArea.appendChild(card);
					scrollToBottom();
					break;
				}

				case 'toolCallResult': {
					const name = message.name;
					const result = message.result;
					
					const card = document.getElementById('tool-' + name);
					if (card) {
						card.className = 'tool-card approved';
						let desc = 'Execution completed.';
						
						if (result.error) {
							card.className = 'tool-card rejected';
							desc = 'Failed: ' + escapeHtml(result.error);
						} else if (name === 'edit_file_patch' && result.success) {
							desc = 'Successfully patched file: <strong>' + escapeHtml(result.filePath) + '</strong>';
						} else if (name === 'write_file' && result.success) {
							desc = 'Successfully wrote ' + result.bytesWritten + ' bytes to ' + escapeHtml(result.filePath);
						} else if (name === 'run_command') {
							desc = 'Command finished with exit code: ' + result.exitCode;
							let outputHTML = '';
							if (result.stdout || result.stderr) {
								const combined = (result.stdout || '') + (result.stderr || '');
								outputHTML += \`
									<div class="terminal-wrapper">
										<button class="btn btn-secondary btn-xs" onclick="toggleTerminal(this)">Show Output</button>
										<div class="terminal-container" style="display: none;">\${escapeHtml(combined)}</div>
									</div>
								\`;
							}
							desc += outputHTML;
						} else if (name === 'search_grep') {
							desc = \`
								<div class="search-results">
									<strong>Grep results for "\${escapeHtml(result.query)}":</strong>
									<div class="search-list">
										\${result.matches.length === 0 ? '<div style="font-size:0.8rem; font-style:italic;">No matches found.</div>' : ''}
										\${result.matches.map(m => \`
											<div class="search-item">
												<span class="search-file">\${escapeHtml(m.filePath)}:\${m.lineNumber}</span>
												<code class="search-code">\${escapeHtml(m.lineContent)}</code>
											</div>
										\`).join('')}
									</div>
								</div>
							\`;
						}
						card.querySelector('.tool-body').innerHTML = desc;
						card.removeAttribute('id');
					}
					scrollToBottom();
					break;
				}
			}
		});

		window.approveTool = function(toolCallId, approved) {
			const card = document.getElementById('approval-' + toolCallId);
			if (card) {
				card.className = 'tool-card ' + (approved ? 'approved' : 'rejected');
				const actions = card.querySelector('.tool-actions');
				if (actions) actions.remove();
				
				const body = card.querySelector('.tool-body');
				// Keep diff preview but change text
				const diffViewer = body.querySelector('.diff-viewer');
				const diffHTML = diffViewer ? diffViewer.outerHTML : '';
				
				body.innerHTML = (approved 
					? 'Action approved and executed.' 
					: 'Action rejected.') + diffHTML;
				card.removeAttribute('id');
			}
			vscode.postMessage({ type: 'respondApproval', toolCallId, approved });
		};
	</script>
</body>
</html>`;
	}
}
