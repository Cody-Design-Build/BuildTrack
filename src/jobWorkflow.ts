export const jobWorkflow = {
  title: 'Create a New Job',
  description: 'Check for duplicates, link the customer and record the scope of work.',
  steps: [
    'Ask for missing details before creating anything. Gather the customer name, any co-owners, contact details if available, full site address and a short description of the work.',
    'Search existing contacts and jobs by name and address. Resolve possible duplicates with me. Reuse verified contacts and stop if the job already exists.',
    'Suggest a job name and status (Lead if undecided). Include known dates and the next step if provided. Show the full summary and wait for my confirmation before saving.',
    'Create the job with all confirmed owners linked. Log the agreed scope on the job and update its About summary from the log.',
    'Read back the job, owners, address and scope. Give me the job link and list anything unfinished. If a step fails, check what was saved before retrying. Do not send messages.',
  ],
};

export const jobPrompt = ['Help me create a new job.', ...jobWorkflow.steps.map((step, i) => `${i + 1}. ${step}`)].join('\n');
