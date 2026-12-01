export async function loadWorkload(file: File, link: string): Promise<File> {
  const limit = 16 * 1024 * 1024;
  if (Boolean(file.name) === Boolean(link)) throw new Error('Choose either a Python file or a workload link.');
  if (file.name) {
    if (!file.name.toLowerCase().endsWith('.py') || !file.size || file.size > limit)
      throw new Error('Choose a nonempty .py file up to 16 MiB.');
    return file;
  }
  const url = new URL(link);
  const extension = url.pathname.toLowerCase().match(/\.(py|ipynb)$/)?.[1];
  if (url.protocol !== 'https:' || url.username || url.password || !extension)
    throw new Error('Use a direct HTTPS link to a .py or .ipynb file.');
  const response = await fetch(url, {
    credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(15000),
  }).catch(() => { throw new Error('Use a public raw link that allows browser downloads.'); });
  if (!response.ok || !response.body) throw new Error('Could not read the workload link.');
  const reader = response.body.getReader();
  const chunks: BlobPart[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new Error('The linked workload exceeds 16 MiB.');
    }
    chunks.push(new Uint8Array(value));
  }
  const source = new Blob(chunks);
  if (!source.size) throw new Error('The linked workload is empty.');
  if (extension === 'py') return new File([source], 'main.py');
  try {
    const notebook = JSON.parse(await source.text());
    const language = notebook.metadata?.language_info?.name ?? notebook.metadata?.kernelspec?.language;
    if (notebook.nbformat !== 4 || language?.toLowerCase() !== 'python') throw new Error();
    const code = notebook.cells.filter((cell: { cell_type: string }) => cell.cell_type === 'code')
      .map((cell: { source: string | string[] }) => Array.isArray(cell.source) ? cell.source.join('') : cell.source)
      .join('\n\n');
    if (!code.trim()) throw new Error();
    return new File([code], 'main.py');
  } catch {
    throw new Error('Use a Python notebook with at least one code cell.');
  }
}
