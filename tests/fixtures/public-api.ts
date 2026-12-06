import { createPatch } from 'diff';
import type { PrChangeFile, PrFileContents } from '../../lib/pr-changes';

/**
 * Public API changes (#397) for the workbench fixture's `?public-api`: `src/client.go` changes an exported function's
 * signature (seen in its patch, so Summary counts it) and an exported method's (compared from both versions in
 * Changes), and edits an unexported helper, which is not public API.
 */
const before = `package client

// Client sends orders to the store.
type Client struct {
\tEndpoint string
\tretries  int
}

// Refund returns an order's payment.
func (c *Client) Refund(order Order) error {
\treturn c.send("refund", order)
}

func (c *Client) send(kind string, order Order) error {
\treturn nil
}

// Connect opens a client.
func Connect(endpoint string) *Client {
\treturn &Client{Endpoint: endpoint}
}
`;
const after = `package client

// Client sends orders to the store.
type Client struct {
\tEndpoint string
\tretries  int
}

// Refund returns an order's payment.
func (c *Client) Refund(order Order, reason string) error {
\treturn c.send("refund", order)
}

func (c *Client) send(kind string, order Order, note string) error {
\treturn nil
}

// Connect opens a client.
func Connect(endpoint string, retries int) *Client {
\treturn &Client{Endpoint: endpoint, retries: retries}
}
`;
const PATH = 'src/client.go';
/** GitHub's patch: the hunks only, from the first `@@`. */
const patch = createPatch(PATH, before, after, '', '', { context: 3 }).replace(/^[\s\S]*?(?=@@)/, '').trimEnd();
const count = (sign: string) => patch.split('\n').filter((line) => line.startsWith(sign) && !line.startsWith(sign.repeat(3))).length;

export const publicApiFixtureFiles: PrChangeFile[] = [
  { path: PATH, status: 'modified', additions: count('+'), deletions: count('-'), changeId: 'public-api-client-v1', patch },
];

export function publicApiFixtureContents(path: string): PrFileContents | undefined {
  return path === PATH ? { before: { kind: 'text', content: before }, after: { kind: 'text', content: after } } : undefined;
}
