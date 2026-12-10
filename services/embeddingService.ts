import { db, handleFirestoreError, OperationType } from '../firebase';
import { collection, addDoc, getDocs, query, limit, orderBy } from 'firebase/firestore';

export interface KnowledgeEntry {
  content: string;
  metadata: any;
  embedding?: number[];
}

export async function generateEmbedding(text: string): Promise<number[]> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(new Error('timeout')), 36000);
  try {
    const res = await fetch('/api/gemini/embed', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error('Embedding failed');
    const data = await res.json();
    return Array.isArray(data.embedding) && data.embedding.length > 0 ? data.embedding : [];
  } catch {
    return new Array(768).fill(0);
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function storeStrategyKnowledge(content: string, metadata: any) {
  try {
    const vector = await generateEmbedding(content);
    const docRef = await addDoc(collection(db, 'neural_knowledge'), {
      content,
      metadata,
      embedding: vector,
      timestamp: Date.now(),
    });
    return docRef.id;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'neural_knowledge');
  }
}

/**
 * Basic "Semantic Search" using cosine similarity (client-side)
 */
export async function findSimilarStrategies(queryText: string, topK: number = 3): Promise<KnowledgeEntry[]> {
  try {
    const queryVector = await generateEmbedding(queryText);
    const snapshot = await getDocs(
      query(collection(db, 'neural_knowledge'), orderBy('timestamp', 'desc'), limit(50))
    );

    const results = snapshot.docs.map((doc) => {
      const data = doc.data();
      return {
        content: data.content,
        metadata: data.metadata,
        embedding: data.embedding,
        similarity: cosineSimilarity(queryVector, Array.isArray(data.embedding) ? data.embedding : []),
      };
    });

    return results
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, topK)
      .map(({ content, metadata }) => ({ content, metadata }));
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, 'neural_knowledge');
    return [];
  }
}

function cosineSimilarity(vecA: number[], vecB: number[]): number {
  if (!Array.isArray(vecA) || !Array.isArray(vecB) || vecA.length === 0 || vecA.length !== vecB.length) {
    return 0;
  }
  let dotProduct = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i++) {
    dotProduct += vecA[i] * vecB[i];
    normA += vecA[i] * vecA[i];
    normB += vecB[i] * vecB[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dotProduct / denom : 0;
}
