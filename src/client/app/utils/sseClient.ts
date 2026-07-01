type SSECallback = (data: string) => void;

class SSEClient {
	private url: string;
	private evtSource: EventSource | null = null;
	private listeners: Set<SSECallback> = new Set();
	private closeTimeout: NodeJS.Timeout | null = null;

	constructor(url: string) {
		this.url = url;
	}

	subscribe(callback: SSECallback): () => void {
		if (this.closeTimeout) {
			clearTimeout(this.closeTimeout);
			this.closeTimeout = null;
		}

		this.listeners.add(callback);

		if (!this.evtSource) {
			this.connect();
		}

		return () => {
			this.listeners.delete(callback);
			if (this.listeners.size === 0) {
				// Wait 5 seconds before closing the EventSource connection
				this.closeTimeout = setTimeout(() => {
					this.disconnect();
				}, 5000);
			}
		};
	}

	private connect() {
		console.log(`[SSEClient] Opening shared EventSource connection to ${this.url}`);
		this.evtSource = new EventSource(this.url);

		this.evtSource.onmessage = event => {
			this.listeners.forEach(listener => {
				try {
					listener(event.data);
				} catch (err) {
					console.error('[SSEClient] Error in listener callback:', err);
				}
			});
		};

		this.evtSource.onerror = err => {
			console.error('[SSEClient] EventSource connection error:', err);
		};
	}

	private disconnect() {
		if (this.evtSource) {
			console.log(`[SSEClient] Closing shared EventSource connection to ${this.url}`);
			this.evtSource.close();
			this.evtSource = null;
		}
	}
}

export const sseClient = new SSEClient('/api/dashboard/live');
