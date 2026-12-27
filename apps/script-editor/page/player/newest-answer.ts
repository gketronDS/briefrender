// The page asks for the video again after every change. An answer that was overtaken by a later
// question is dropped, whichever of the two arrives first.
export function askForNewest<Answer>(ask: () => Promise<Answer>, show: (answer: Answer) => void): () => Promise<void> {
  let askedCount = 0;
  return async () => {
    askedCount += 1;
    const question = askedCount;
    const answer = await ask();
    if (question === askedCount) {
      show(answer);
    }
  };
}
