import { QueryCache, QueryClient } from "@tanstack/react-query";
import { retryUnlessRefused } from "./api-client";
import { isClosedAnswer } from "./closed-answer";

/**
 * The app's store of loaded data. React Query keeps the old data next to the error when a reload fails. That is right
 * for a lost connection, but not when the thing closed for this person (spec 086): a screen that reads only `data`
 * would go on showing it. So the data goes when the server answers that it is not there.
 */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    queryCache: new QueryCache({
      onError: (error, query) => {
        if (query.state.data !== undefined && isClosedAnswer(error)) query.setState({ data: undefined, dataUpdatedAt: 0 });
      },
    }),
    defaultOptions: { queries: { staleTime: 30_000, retry: retryUnlessRefused } },
  });
}
