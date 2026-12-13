export class QueryClient {
}

export interface QueryFunctionContext<TQueryKey extends ReadonlyArray<unknown> = ReadonlyArray<unknown>> {
  queryKey: TQueryKey;
}

export interface UseQueryOptions<
  TData = unknown,
  TError = Error,
  TSelected = TData,
  TQueryKey extends ReadonlyArray<unknown> = ReadonlyArray<unknown>
> {
  queryKey: TQueryKey;
  queryFn: (context: QueryFunctionContext<TQueryKey>) => Promise<TData> | TData;
}

export interface UseQueryResult<TData = unknown, TError = Error> {
  data: TData | undefined;
  isLoading: boolean;
  error: TError | null;
}

export function useQuery<
  TData = unknown,
  TError = Error,
  TSelected = TData,
  TQueryKey extends ReadonlyArray<unknown> = ReadonlyArray<unknown>
>(
  options: UseQueryOptions<TData, TError, TSelected, TQueryKey>,
  queryClient?: QueryClient
): UseQueryResult<TSelected, TError>;